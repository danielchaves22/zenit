import { hash } from './bank-statement-parser';
import { OpenFinanceError, requireCardLink } from './open-finance-access';
import { cardMovementKey, readCardBill, readUnassignedCardActivity } from './open-finance-card';
import { Prisma } from '@prisma/client';
import type { CreditCardReconciliationSessionContext } from './credit-card-reconciliation-session.service';

type Context = CreditCardReconciliationSessionContext;
type Source = Awaited<ReturnType<typeof readCardBill>>;
type Session = {
  sourceType: string;
  openFinanceAccountKey?: string | null;
  openFinanceBillKey?: string | null;
  fileHash: string;
  fileData: Uint8Array;
  referenceYear: number;
  referenceMonth: number;
};

function personalScope(context: Context) {
  if (context.appKey !== 'ZENIT_CASH' || !context.role ||
      process.env.PLUGGY_COMPANY_ID !== String(context.companyId) ||
      process.env.PLUGGY_USER_ID !== String(context.userId)) {
    throw new OpenFinanceError('Esta conciliação pertence ao titular do Open Finance.', 403);
  }
  return { ...context, role: context.role };
}

export function checkSessionOwner(context: Context, session: {sourceType: string; createdBy: number} | null) {
  if (session?.sourceType !== 'OPEN_FINANCE') return;
  personalScope(context);
  if (session.createdBy !== context.userId) {
    throw new OpenFinanceError('Esta conciliação pertence a outro titular.', 403);
  }
}

// Keep the reviewed evidence stable across pagination, without retaining API identifiers.
function snapshotItems(accountKey: string, movements: Source['movements']) {
  const items = movements.map(m => ({
    id: cardMovementKey(accountKey, m.id),
    date: m.date,
    purchaseDate: m.purchaseDate,
    amount: m.amount,
    description: m.description,
    installmentNumber: m.installmentNumber,
    totalInstallments: m.totalInstallments,
    openFinance: {
      category: m.category, categoryId: m.categoryId, merchant: m.merchant,
      descriptionRaw: m.descriptionRaw, operationType: m.operationType
    }
  })).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (new Set(items.map(i => i.id)).size !== items.length) {
    throw new OpenFinanceError('A Pluggy retornou lançamentos repetidos. Consulte a fatura novamente.', 409);
  }
  return items;
}

export function snapshotFromBill(source: Source) {
  const { accountKey, bill, movements } = source;
  if (!movements.length) throw new OpenFinanceError('A fatura ainda não tem lançamentos efetivados disponíveis.', 409);
  return { accountKey, billKey: bill.key, dueDate: bill.dueDate, totalAmount: bill.totalAmount,
    items: snapshotItems(accountKey, movements) };
}

type SnapshotItem = ReturnType<typeof snapshotItems>[number] & { openFinance: { unavailable?: boolean } };
type ProvisionalSnapshot = {
  provisional: true;
  referenceYear: number;
  referenceMonth: number;
  accountKey: string;
  totalAmount: string;
  items: SnapshotItem[];
};
export type CardSnapshot = (Omit<ReturnType<typeof snapshotFromBill>, 'items'> &
  { provisional?: false; items: SnapshotItem[] }) | ProvisionalSnapshot;

export async function fetchProvisionalSnapshot(
  context: Context, itemKeys: string[], referenceYear: number, referenceMonth: number,
  previousFileData?: Uint8Array
) {
  const owner = personalScope(context);
  const previous: CardSnapshot | undefined = previousFileData
    ? JSON.parse(Buffer.from(previousFileData).toString('utf8')) : undefined;
  if (previous && (!previous.provisional || previous.referenceMonth !== referenceMonth ||
      previous.referenceYear !== referenceYear)) {
    throw new OpenFinanceError('A conciliação provisória não corresponde à fatura escolhida.', 409);
  }
  const selected = new Set(previous?.items.map(row => row.id));
  for (const key of itemKeys) {
    if (selected.has(key)) throw new OpenFinanceError('Selecione cada compra apenas uma vez.', 409);
    selected.add(key);
  }
  if (!selected.size || selected.size > 5000) {
    throw new OpenFinanceError('Selecione entre 1 e 5.000 lançamentos para a conciliação provisória.');
  }
  const { accountKey, movements } = await readUnassignedCardActivity(owner);
  if (previous && previous.accountKey !== accountKey) {
    throw new OpenFinanceError('O vínculo do cartão mudou. Consulte a fatura novamente.', 409);
  }
  const items: SnapshotItem[] = snapshotItems(accountKey,
    movements.filter(row => selected.has(cardMovementKey(accountKey, row.id))));
  const present = new Set(items.map(row => row.id));
  if (itemKeys.some(key => !present.has(key))) {
    throw new OpenFinanceError('Uma compra selecionada não está mais disponível neste cartão. Atualize a lista.', 409);
  }
  // A previously reviewed purchase may be outside the 60-day window or already billed.
  // Retain its evidence and decision until the user reviews the official bill.
  for (const row of previous?.items ?? []) {
    if (!present.has(row.id)) items.push({ ...row, openFinance: { ...row.openFinance, unavailable: true } });
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const snapshot: ProvisionalSnapshot = {
    provisional: true, referenceYear, referenceMonth, accountKey,
    totalAmount: items.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0)).toFixed(2),
    items
  };
  return {
    openFinanceAccountKey: accountKey,
    openFinanceBillKey: null,
    fileData: Buffer.from(JSON.stringify(snapshot)),
    fileName: 'Open Finance · provisória ' + String(referenceMonth).padStart(2, '0') + '/' + referenceYear
  };
}

export async function fetchCardSnapshot(context: Context, billKey: string) {
  const source = await readCardBill(personalScope(context), billKey);
  const snapshot = snapshotFromBill(source);
  if (snapshot.billKey !== billKey) throw new OpenFinanceError('A fatura selecionada mudou.', 409);
  return {
    openFinanceAccountKey: snapshot.accountKey,
    openFinanceBillKey: snapshot.billKey,
    fileData: Buffer.from(JSON.stringify(snapshot)),
    fileName: 'Open Finance · vencimento ' + snapshot.dueDate.split('-').reverse().join('/')
  };
}

// Do not hold database locks during network calls. Recheck the local link under the account lock.
export async function validateCardLink(context: Context, tx: Prisma.TransactionClient, accountKey: string) {
  const { link } = await requireCardLink(personalScope(context), tx);
  if (hash(link.remoteAccountId) !== accountKey) {
    throw new OpenFinanceError('O vínculo do cartão mudou. Consulte a fatura novamente.', 409);
  }
}

export async function verifyCardSnapshot(context: Context, session: Session, itemIds: string[]) {
  if (session.sourceType !== 'OPEN_FINANCE') return;
  if (!session.openFinanceAccountKey) {
    throw new OpenFinanceError('Consulte novamente a fatura do Open Finance.', 409);
  }
  const latest = session.openFinanceBillKey
    ? await fetchCardSnapshot(context, session.openFinanceBillKey)
    : await fetchProvisionalSnapshot(context, [], session.referenceYear, session.referenceMonth, session.fileData);
  if (!latest.openFinanceBillKey) {
    const snapshot: ProvisionalSnapshot = JSON.parse(latest.fileData.toString('utf8'));
    const present = new Set(snapshot.items.filter(row => !row.openFinance.unavailable).map(row => row.id));
    if (itemIds.some(id => !present.has(id))) {
      throw new OpenFinanceError('Uma compra selecionada não está mais disponível. Atualize a fatura antes de continuar.', 409);
    }
  }
  if (latest.openFinanceAccountKey !== session.openFinanceAccountKey || hash(latest.fileData) !== session.fileHash) {
    throw new OpenFinanceError('A fatura mudou no Open Finance. Consulte novamente e revise os lançamentos antes de importar.', 409);
  }
}
