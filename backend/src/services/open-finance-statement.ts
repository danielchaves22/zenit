import { CashOpenFinanceLink, Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { BankContext, monthRange } from './bank-reconciliation.service';
import { day } from './bank-reconciliation-matching';
import { hash, normalizeDescription } from './bank-statement-parser';
import { bankSource, lockCashAccount, OpenFinanceError, personalClient, requireLink } from './open-finance-access';
import { PluggyMovement } from './pluggy-client';

type Db = Prisma.TransactionClient;
type Review = { status: 'NEW' | 'EXISTING' | 'REVIEW'; reason?: string };
const changed = () =>
  new OpenFinanceError('O extrato ou a conciliação mudou. Busque uma nova prévia antes de importar.', 409);
const identity = (link: CashOpenFinanceLink, row: PluggyMovement) =>
  hash(JSON.stringify(['pluggy', link.remoteAccountId, row.id]));

async function fetchMovements(context: BankContext, month: string) {
  const { link } = await requireLink(context);
  const client = personalClient(context, link.itemId);
  const rows = await client.getTransactions(link.remoteAccountId, month, link.itemId);
  if (rows.length > 5000) throw new OpenFinanceError('O extrato mensal excede o limite de 5.000 movimentos.');
  const native = new Set<string>();
  for (const row of rows) {
    if (
      !row.date.startsWith(month + '-') ||
      !row.description.trim() ||
      row.description.length > 2000 ||
      (row.providerId?.length || 0) > 150 ||
      new Prisma.Decimal(row.amount).isZero()
    ) {
      throw new OpenFinanceError('Há movimentos inválidos no extrato. Confira a conexão antes de importar.');
    }
    if (row.providerId) {
      if (native.has(row.providerId))
        throw new OpenFinanceError('O banco retornou identificadores repetidos. Confira o extrato.');
      native.add(row.providerId);
    }
  }
  return { link, rows };
}

async function review(db: Db, link: CashOpenFinanceLink, month: string, rows: PluggyMovement[]) {
  const range = monthRange(month);
  const ids = rows.map((row) => identity(link, row));
  const stored = await db.bankStatementItem.findMany({
    where: {
      accountId: link.accountId,
      OR: [
        { date: range },
        { identityKey: { in: ids.map((id) => 'OF:' + id) } },
        { externalId: { in: rows.flatMap((r) => (r.providerId ? [r.providerId] : [])) } }
      ]
    },
    select: { identityKey: true, date: true, amount: true, externalId: true, description: true },
    orderBy: { id: 'asc' }
  });
  const byId = new Map(stored.map((item) => [item.identityKey, item]));
  const byNative = new Map(stored.filter((i) => i.externalId).map((i) => [i.externalId, i]));
  const byValue = new Map<string, (typeof stored)[number]>();
  for (const item of stored) {
    const key = day(item.date) + '/' + item.amount.toFixed(2);
    if (!byValue.has(key) || !item.identityKey.startsWith('OF:') || !item.externalId) byValue.set(key, item);
  }
  let credits = new Prisma.Decimal(0),
    debits = new Prisma.Decimal(0);
  const movements = rows.map((row, index) => {
    const id = ids[index];
    const old = byId.get('OF:' + id) || (row.providerId ? byNative.get(row.providerId) : undefined);
    const possible = byValue.get(row.date + '/' + row.amount);
    const state: Review = { status: 'NEW' };
    if (old) {
      state.status = 'EXISTING';
      if (!old.amount.equals(row.amount) || day(old.date) !== row.date) {
        state.reason =
          'O banco alterou a data ou o valor de um movimento já importado. Confira a divergência na conciliação.';
      } else if (old.description !== row.description)
        state.reason = 'Mesmo identificador bancário com descrição diferente.';
    } else if (possible && (!possible.identityKey.startsWith('OF:') || !possible.externalId || !row.providerId)) {
      state.status = 'REVIEW';
      state.reason = 'Mesmo dia e valor de um movimento já importado: ' + possible.description.slice(0, 150);
    }
    if (row.amount.startsWith('-')) debits = debits.plus(row.amount);
    else credits = credits.plus(row.amount);
    return {
      id,
      date: row.date,
      amount: row.amount,
      description: row.description,
      descriptionRaw: row.descriptionRaw,
      category: row.category,
      ...state
    };
  });
  // Pluggy lists newest first. Never substitute today's running balance for a historical close.
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const latest = rows[0];
  const closing =
    latest?.date < today && latest.balance != null && rows.every((r) => r.date <= latest.date) ? latest : null;
  const warnings: string[] = [];
  if (!closing && rows.length) warnings.push('Sem saldo de fechamento confirmado para o último dia do extrato.');
  if (movements.some((m) => m.status === 'EXISTING' && m.reason))
    warnings.push('Há identificadores já importados com dados diferentes. Nenhum registro existente será alterado.');
  // Rebuild the entire preview at confirmation. No personal data in tokens or server-side draft caches.
  const token = hash(JSON.stringify([link.id, link.userId, link.companyId, month, rows, movements, closing?.date]));
  return {
    token,
    month,
    bankName: link.bankName,
    credits: credits.toFixed(2),
    debits: debits.toFixed(2),
    closingBalance: closing?.balance ?? null,
    balanceDate: closing?.date ?? null,
    warnings,
    movements
  };
}

export async function previewStatement(context: BankContext, month: string) {
  const { link, rows } = await fetchMovements(context, month);
  await requireLink(context, prisma, link.id);
  return review(prisma, link, month, rows);
}

export async function importStatement(context: BankContext, month: string, token: string, ids: string[]) {
  const { link, rows } = await fetchMovements(context, month);
  const { accountId, userId } = context;
  return prisma.$transaction(
    async (db) => {
      await lockCashAccount(db, context);
      await requireLink(context, db, link.id);
      const current = await db.bankReconciliation.upsert({
        where: { accountId_month: { accountId, month } },
        update: {},
        create: { accountId, month }
      });
      if (current.status === 'COMPLETED')
        throw new OpenFinanceError('Reabra o mês antes de importar outro extrato.', 409);
      const preview = await review(db, link, month, rows);
      const chosen = new Set(ids);
      const selected = preview.movements.flatMap((movement, index) =>
        chosen.has(movement.id) ? [{ movement, row: rows[index] }] : []
      );
      if (selected.length !== ids.length || !selected.length) throw changed();
      if (selected.every((s) => s.movement.status === 'EXISTING')) return { created: 0, reused: selected.length };
      if (preview.token !== token || selected.some((s) => s.movement.status === 'EXISTING')) throw changed();

      const imported = await db.bankStatementImport.create({
        data: {
          accountId,
          createdBy: userId,
          importedForMonth: month,
          bank: bankSource(link.bankCode),
          format: 'API',
          fileHash: hash(JSON.stringify(['pluggy', token, selected.map((s) => s.movement.id)])),
          fileName: 'Open Finance · ' + link.bankName.slice(0, 180) + ' · ' + month,
          // The file column is mandatory for the legacy flow. Only selected movements are retained here.
          fileData: Buffer.alloc(0),
          metadata: {
            source: 'PLUGGY',
            accountKey: hash(link.remoteAccountId),
            balanceDate: preview.balanceDate,
            closingBalance: preview.closingBalance,
            importedAt: new Date().toISOString()
          }
        },
        select: { id: true }
      });
      for (let offset = 0; offset < selected.length; offset += 200) {
        const batch = selected.slice(offset, offset + 200);
        const created = await db.bankStatementItem.createManyAndReturn({
          data: batch.map(({ movement, row }) => ({
            accountId,
            date: new Date(row.date),
            amount: row.amount,
            description: row.description,
            normalizedDescription: normalizeDescription(row.description),
            externalId: row.providerId || null,
            identityKey: 'OF:' + movement.id
          })),
          select: { id: true, identityKey: true }
        });
        const itemIds = new Map(created.map((i) => [i.identityKey, i.id]));
        const items = batch.map((s) => ({ itemId: itemIds.get('OF:' + s.movement.id)!, row: s.row }));
        await db.cashOpenFinanceMovement.createMany({
          data: items.map(({ itemId, row }) => ({
            itemId,
            descriptionRaw: row.descriptionRaw,
            categoryId: row.categoryId,
            category: row.category,
            merchant: row.merchant,
            operationType: row.operationType
          }))
        });
        await db.bankStatementImportItem.createMany({
          data: items.map(({ itemId }, i) => ({
            itemId,
            importId: imported.id,
            position: offset + i
          }))
        });
      }
      await db.bankReconciliationEvent.create({
        data: {
          reconciliationId: current.id,
          userId,
          action: 'IMPORT',
          details: { importId: imported.id, source: 'PLUGGY', created: selected.length, reused: 0 }
        }
      });
      await db.bankMatchCache.deleteMany({ where: { accountId } });
      return { created: selected.length, reused: 0 };
    },
    { isolationLevel: 'Serializable', timeout: 30000 }
  );
}
