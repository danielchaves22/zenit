import { hash } from './bank-statement-parser';
import prisma from '../lib/prisma';
import type { BankContext } from './bank-reconciliation.service';
import { OpenFinanceError, personalClient, requireCardLink } from './open-finance-access';
import type { PluggyBill } from './pluggy-client';

function publicBill(accountKey: string, bill: PluggyBill) {
  return {
    // Stable across a re-link to the same provider account, never portable to another card.
    key: hash(JSON.stringify(['pluggy-bill', accountKey, bill.id])),
    dueDate: bill.dueDate,
    totalAmount: bill.totalAmount
  };
}

// A movement can acquire a bill later. Its opaque identity must not include that bill.
export function cardMovementKey(accountKey: string, movementId: string) {
  return hash(accountKey + ':' + movementId);
}

export async function readUnassignedCardActivity(context: BankContext) {
  const { link } = await requireCardLink(context);
  const client = personalClient(context, link.itemId);
  const { bills, movements } = await client.getCardStatement(link.remoteAccountId, link.itemId);
  await requireCardLink(context, undefined, link.id);
  const accountKey = hash(link.remoteAccountId);
  return {
    bankName: link.bankName,
    maskedNumber: link.maskedNumber,
    bills: bills.map(bill => publicBill(accountKey, bill)),
    accountKey,
    movements: movements.filter(row => !row.billId)
  };
}

export async function listCardBills(context: BankContext) {
  const { accountKey, bankName, maskedNumber, bills, movements } = await readUnassignedCardActivity(context);
  const unassigned = movements.map(({ id, date, description, amount, status }) => ({
    key: cardMovementKey(accountKey, id), date, description, amount, status
  }));
  const claimed = unassigned.length ? await prisma.creditCardReconciliationItem.findMany({
    where: {
      sourceItemId: { in: unassigned.map(row => row.key) },
      session: {
        accountId: context.accountId, account: { companyId: context.companyId },
        createdBy: context.userId, sourceType: 'OPEN_FINANCE',
        openFinanceAccountKey: accountKey, openFinanceBillKey: null
      }
    },
    select: { sourceItemId: true, session: { select: { referenceMonth: true, referenceYear: true } } }
  }) : [];
  const references = new Map(claimed.map(({ sourceItemId, session }) => [
    sourceItemId, String(session.referenceMonth).padStart(2, '0') + '/' + session.referenceYear
  ]));
  return {
    bankName, maskedNumber, bills,
    unassigned: unassigned.map(row => ({ ...row, assignedReference: references.get(row.key) }))
  };
}

export async function readCardBill(context: BankContext, key: string) {
  const { link } = await requireCardLink(context);
  const client = personalClient(context, link.itemId);
  const accountKey = hash(link.remoteAccountId);
  const { selected, movements } = await client.getCardStatement(
    link.remoteAccountId, link.itemId, bill => publicBill(accountKey, bill).key === key
  );
  await requireCardLink(context, undefined, link.id);
  if (!selected || publicBill(accountKey, selected).key !== key) {
    throw new OpenFinanceError('Fatura indisponível para este cartão. Consulte o Open Finance novamente.', 409);
  }
  if (!movements.length) {
    throw new OpenFinanceError('A Pluggy ainda não informou lançamentos efetivados para esta fatura.', 409);
  }
  if (movements.length > 5000) throw new OpenFinanceError('A fatura excede o limite de 5.000 lançamentos.');
  if (movements.some(row => row.status !== 'POSTED' || row.billId !== selected.id)) {
    throw new OpenFinanceError('Há lançamentos incompatíveis com a fatura. Consulte o Open Finance novamente.', 409);
  }
  return { bill: publicBill(accountKey, selected), linkId: link.id, accountKey, movements };
}
