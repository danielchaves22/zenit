import type { Prisma, CreditCardReconciliationSession } from '@prisma/client';
import { hash } from './bank-statement-parser';
import { movementIdentity } from './credit-card-reconciliation-refresh';
import type { ReconciliationPreviewItem as Movement } from './credit-card-statement-reconciliation.service';

type Session = Pick<CreditCardReconciliationSession, 'id' | 'createdBy' | 'accountId' |
  'openFinanceAccountKey' | 'openFinanceBillKey' | 'sourceType' | 'revision' | 'referenceYear' | 'referenceMonth'>;
type Decision = {
  sourceItemId: string; fingerprints: string[]; resolution: string;
  transactionIds: number[]; transactionEvidence: string[];
};
type Previous = {
  reference: string; label: string; blockImport: boolean; canTransfer: boolean;
  token?: string; reason?: string; blockConfirmation?: boolean; retryFixedTransactionId?: number;
  choices?: Array<{ token: string; label: string }>; allowDistinct?: boolean;
};
type Candidate = { view: Previous; decisions?: Map<string, Decision>; reviewKey?: string };

function reference(session: Pick<Session, 'referenceYear' | 'referenceMonth'>) {
  return String(session.referenceMonth).padStart(2, '0') + '/' + session.referenceYear;
}

// An invoice reassignment is allowed. An edited amount, date or installment
// must be reviewed separately, even when the transaction ID is unchanged.
function evidence(value: unknown) {
  const tx = value as { id: number; amount: unknown; date: string | Date; installmentNumber?: number };
  return hash(JSON.stringify([tx.id, String(tx.amount), new Date(tx.date).toISOString(), tx.installmentNumber ?? 1]));
}

function fingerprints(item: Movement) {
  return ([undefined, 'amount', 'date'] as const).map((omit, i) => hash(i + ':' + movementIdentity(item, omit)));
}

export function decisionEvidence(item: {
  snapshot: Prisma.JsonValue; transactions: { transactionSnapshot: Prisma.JsonValue }[]
}) {
  return {
    fingerprints: fingerprints(item.snapshot as unknown as Movement),
    transactionEvidence: item.transactions.map(link => evidence(link.transactionSnapshot))
  };
}

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

// Scope by the Cash account, remote card and owner. A reference change can
// carry a decision only by exact ID. A similar description alone never suffices.
export async function previousDecisions(
  tx: Prisma.TransactionClient, companyId: number, session: Session, items: Movement[]
) {
  const result = new Map<string, Candidate>();
  if (session.sourceType !== 'OPEN_FINANCE' || !session.openFinanceAccountKey || !items.length) return result;
  const scope = { accountId: session.accountId, createdBy: session.createdBy, sourceType: 'OPEN_FINANCE' as const,
    openFinanceAccountKey: session.openFinanceAccountKey, account: { companyId } };
  const ids = new Set(items.map(item => item.id));
  const other = await tx.creditCardReconciliationItem.findMany({
    where: { session: { ...scope, id: { not: session.id } }, sourceItemId: { in: [...ids] } },
    select: { sourceItemId: true, session: { select: { referenceYear: true, referenceMonth: true } } }
  });
  for (const row of other) {
    result.set(row.sourceItemId, { view: {
      reference: reference(row.session), label: 'Compra em outra conciliação',
      canTransfer: false, blockImport: true, blockConfirmation: true,
      reason: 'Atualize primeiro a fatura de origem com os dados definitivos para liberar a decisão.'
    } });
  }

  // A missing provisional item still holds its claims before promotion.
  const missing = new Set(items.filter(item => item.openFinance?.unavailable).flatMap(fingerprints));
  const events = await tx.creditCardReconciliationEvent.findMany({
    where: { session: scope, OR: [
      { action: 'REFRESH', details: { path: ['provisionalAccount'], equals: session.openFinanceAccountKey } },
      { action: 'REVIEW_DISTINCT', sessionId: session.id, itemId: { not: null } }
    ] },
    orderBy: { id: 'desc' },
    select: { id: true, action: true, sessionId: true, details: true,
      session: { select: { referenceMonth: true, referenceYear: true } } }
  });
  if (!events.length && !missing.size) return result;
  type Entry = { row: Decision; event: typeof events[number] };
  const reviewed = new Set<string>();
  const byId = new Map<string, Entry>();
  const byFingerprint = new Map<string, Entry[]>();
  for (const event of events) {
    if (event.action === 'REVIEW_DISTINCT') {
      reviewed.add((event.details as { reviewKey: string }).reviewKey);
      continue;
    }
    const { retired } = event.details as unknown as { retired: Decision[] };
    for (const row of retired) {
      if (row.resolution === 'PENDING' || byId.has(row.sourceItemId)) continue;
      byId.set(row.sourceItemId, { row, event });
      if (session.id !== event.sessionId || ids.has(row.sourceItemId)) continue;
      for (const key of row.fingerprints) {
        const group = byFingerprint.get(key) ?? [];
        group.push({ row, event });
        byFingerprint.set(key, group);
      }
    }
  }

  const itemKeys = items.map(fingerprints);
  const count = new Map<string, number>();
  for (const [fp] of itemKeys) count.set(fp, (count.get(fp) ?? 0) + 1);
  const matches = items.flatMap((item, index) => {
    if (result.has(item.id) || item.openFinance?.unavailable) return [];
    const keys = itemKeys[index];
    if (keys.some(k => missing.has(k))) {
      result.set(item.id, { view: {
        reference: reference(session), label: 'Possível troca de identificador',
        canTransfer: false, blockImport: true, blockConfirmation: true,
        reason: 'Uma compra semelhante saiu da lista do banco. Compare com a fatura definitiva antes de importar.'
      } });
      return [];
    }
    const same = byId.get(item.id);
    const exact = byFingerprint.get(keys[0]);
    const options = same ? [same] : exact ?? [...new Set(keys.slice(1).flatMap(k => byFingerprint.get(k) ?? []))];
    if (!options.length) return [];
    return [{ item, options, sameId: !!same, fingerprint: keys[0] }];
  });
  const transactionIds = [...new Set(matches.flatMap(m => m.options.flatMap(o => o.row.transactionIds)))].filter(Number.isInteger);
  const records = transactionIds.length ? await tx.financialTransaction.findMany({
    where: { companyId, id: { in: transactionIds }, archivedAt: null, status: { not: 'CANCELED' },
      isExternalCreditCardSettlement: false, creditCardInvoice: { accountId: session.accountId } },
    select: { id: true, amount: true, date: true, description: true, installmentNumber: true,
      openFinanceCardMovementKey: true, recurringTransactionId: true,
      creditCardInvoice: { select: { referenceMonth: true, referenceYear: true } },
      creditCardReconciliationLinks: { select: { id: true } } }
  }) : [];
  const available = new Map(records.map(r => [r.id, r]));
  for (const { item, options, sameId, fingerprint } of matches) {
    const { row: first, event: original } = options[0];
    const reviewKey = hash(JSON.stringify([session.id, item.id, fingerprint, options.map(o => [o.event.id, o.row.sourceItemId])]));
    if (!sameId && reviewed.has(reviewKey)) continue;
    const ambiguous = !sameId && (options.length > 1 || count.get(fingerprint)! > 1 || fingerprint !== first.fingerprints[0]);
    const view: Previous = {
      reference: reference(original.session), blockImport: false, canTransfer: false,
      label: ambiguous ? 'Compras semelhantes na provisória' : first.resolution === 'IGNORED' ? 'Compra ignorada'
        : first.resolution === 'IMPORTED' ? 'Compra importada' : 'Compra vinculada'
    };
    const decisions = new Map<string, Decision>();
    const choices: NonNullable<Previous['choices']> = [];
    for (const { row, event } of options) {
      const ignore = row.resolution === 'IGNORED';
      const linked = row.transactionIds.map(id => available.get(id));
      if (!sameId && linked.some(r => r?.creditCardReconciliationLinks.length)) continue;
      if (linked.some(Boolean)) view.blockImport = true;
      if (!session.openFinanceBillKey) {
        view.reason = 'Confira a compra na fatura definitiva antes de transferir a decisão.';
      } else if (row.resolution === 'LINKED_FIXED') {
        // A generic confirmation would lose the fixed occurrence and any
        // expressly accepted difference. Require a fresh fixed-link choice.
        const fixed = linked[0];
        if (fixed?.recurringTransactionId && !fixed.creditCardReconciliationLinks.length &&
            fixed.creditCardInvoice && reference(fixed.creditCardInvoice) === reference(session)) {
          view.retryFixedTransactionId = fixed.id;
        }
        view.reason = 'Confira a ocorrência da despesa fixa e escolha novamente o valor que deseja manter.';
      } else if (sameId && row.fingerprints[0] !== fingerprint) {
        view.reason = 'O banco alterou a compra. Revise os dados antes de decidir.';
      } else if (!ignore && (!linked.length || linked.some((record, i) => !record ||
        record.creditCardReconciliationLinks.length || evidence(record) !== row.transactionEvidence[i] ||
        (record.openFinanceCardMovementKey && record.openFinanceCardMovementKey !== row.sourceItemId &&
          record.openFinanceCardMovementKey !== item.id)))) {
        view.reason = 'O vínculo anterior mudou ou está em uso. Confira o lançamento no Cash.';
      } else if (linked.some(record => record?.creditCardInvoice && reference(record.creditCardInvoice) !== reference(session))) {
        view.reason = 'O lançamento está em outra fatura. Confira a referência no Cash antes de transferir o vínculo.';
      } else if ((ignore && !ambiguous) || (!ignore && (item.canImport || item.canImportAsCredit))) {
        const token = hash(JSON.stringify([reviewKey, session.revision, event.id, row.sourceItemId]));
        decisions.set(token, row);
        if (ambiguous) {
          const label = linked.map(r => r ? '#' + r.id + ' · ' + r.description + ' · ' + money.format(Number(r.amount)) : '').join(' + ');
          choices.push({ token, label });
        } else view.token = token;
      }
    }
    if (!sameId && !view.reason && !decisions.size && !view.blockImport) continue;
    view.canTransfer = decisions.size > 0;
    if (choices.length) view.choices = choices;
    if (!sameId && session.openFinanceBillKey && view.blockImport) {
      view.allowDistinct = true;
      view.token ??= hash(JSON.stringify([reviewKey, session.revision, 'distinct']));
    }
    if (view.canTransfer) {
      view.reason = sameId
        ? 'A transferência reaproveita a decisão sem movimentar lançamentos financeiros.'
        : 'O identificador mudou. Confira o lançamento antes de transferir a decisão. O valor do Cash será mantido.';
    }
    result.set(item.id, { view, decisions, reviewKey });
  }
  return result;
}
