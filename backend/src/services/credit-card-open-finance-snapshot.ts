import { hash } from './bank-statement-parser';
import { OpenFinanceError, requireCardLink } from './open-finance-access';
import { readCardBill } from './open-finance-card';
import type { Prisma } from '@prisma/client';
import type { CreditCardReconciliationSessionContext } from './credit-card-reconciliation-session.service';

type Context = CreditCardReconciliationSessionContext;
type Source = Awaited<ReturnType<typeof readCardBill>>;
type Session = {
  sourceType: string;
  openFinanceAccountKey?: string | null;
  openFinanceBillKey?: string | null;
  fileHash: string;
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
export function snapshotFromBill(source: Source) {
  const { accountKey, bill, movements } = source;
  if (!movements.length) throw new OpenFinanceError('A fatura ainda não tem lançamentos efetivados disponíveis.', 409);
  const items = movements.map(m => ({
    id: hash(accountKey + ':' + m.id),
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
  return { accountKey, billKey: bill.key, dueDate: bill.dueDate, totalAmount: bill.totalAmount, items };
}

export type CardSnapshot = ReturnType<typeof snapshotFromBill>;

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

export async function verifyCardSnapshot(context: Context, session: Session) {
  if (session.sourceType !== 'OPEN_FINANCE') return;
  if (!session.openFinanceBillKey || !session.openFinanceAccountKey) {
    throw new OpenFinanceError('Consulte novamente a fatura do Open Finance.', 409);
  }
  const latest = await fetchCardSnapshot(context, session.openFinanceBillKey);
  if (latest.openFinanceAccountKey !== session.openFinanceAccountKey || hash(latest.fileData) !== session.fileHash) {
    throw new OpenFinanceError('A fatura mudou no Open Finance. Consulte novamente e revise os lançamentos antes de importar.', 409);
  }
}
