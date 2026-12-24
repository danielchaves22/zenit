import { hash } from './bank-statement-parser';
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

export async function listCardBills(context: BankContext) {
  const { link } = await requireCardLink(context);
  const client = personalClient(context, link.itemId);
  const { bills, movements } = await client.getCardStatement(link.remoteAccountId, link.itemId);
  await requireCardLink(context, undefined, link.id);
  const accountKey = hash(link.remoteAccountId);
  return {
    bankName: link.bankName,
    maskedNumber: link.maskedNumber,
    bills: bills.map(bill => publicBill(accountKey, bill)),
    // Unassigned entries are for reference only and cannot be submitted for import.
    unassigned: movements.filter(row => !row.billId)
      .map(({ date, description, amount, status }) => ({ date, description, amount, status }))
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
