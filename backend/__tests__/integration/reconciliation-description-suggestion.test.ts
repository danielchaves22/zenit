import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { normalizeCreditCardHistoryDescription } from '../../src/services/credit-card-reconciliation-history.service';
import {
  loadConfirmedExpenseHistory,
  loadExpenseCategoriesByDescription,
  loadReconciliationDescriptionSuggestions,
  sameHistoryDescription
} from '../../src/services/reconciliation-description-suggestion.service';

const db = new PrismaClient();
const date = new Date('2026-11-01T00:00:00Z');
const raw = 'Café-010 A&B';
const alternate = 'Cafe / 010 A&B';

async function fixture(tx: Prisma.TransactionClient) {
  const user = await tx.user.create({ data: { name: 'Reader', email: `${randomUUID()}@test.invalid`, password: 'test' } });
  const company = await tx.company.create({ data: { name: 'Global reconciliation', code: 75813924 } });
  const companyId = company.id, userId = user.id;
  const membership = await tx.userCompany.create({ data: { userId, companyId, role: 'USER', manageFinancialAccounts: true } });
  const app = await tx.ecosystemApp.upsert({ where: { appKey: 'ZENIT_CASH' }, update: { isActive: true },
    create: { appKey: 'ZENIT_CASH', name: 'Cash' } });
  await tx.companyAppEntitlement.create({ data: { companyId, appId: app.id } });
  const grant = await tx.userAppGrant.create({ data: { userId, companyId, appId: app.id } });
  const card = await tx.financialAccount.create({ data: { companyId, type: 'CREDIT_CARD', name: 'Card' } });
  const bank = await tx.financialAccount.create({ data: { companyId, type: 'CHECKING', name: 'Bank' } });
  const hidden = await tx.financialAccount.create({ data: { companyId, type: 'CHECKING', name: 'Hidden' } });
  await tx.userFinancialAccountAccess.createMany({ data: [card, bank].map(a => ({ companyId, userId, grantedBy: userId, financialAccountId: a.id })) });
  const invoice = await tx.creditCardInvoice.create({ data: { accountId: card.id, referenceYear: 2026, referenceMonth: 11, closingDate: date, dueDate: date } });
  const expense = await tx.financialTransaction.create({ data: { companyId, createdBy: userId, fromAccountId: card.id, creditCardInvoiceId: invoice.id,
    type: 'EXPENSE', amount: 50, date, description: 'Descrição do cartão' } });
  await tx.creditCardDescriptionHistory.create({ data: {
    accountId: card.id, invoiceId: invoice.id, transactionId: expense.id, sourceType: 'NUBANK_OFX', sourceDescription: raw,
    sourceHash: createHash('sha256').update(normalizeCreditCardHistoryDescription(raw)).digest('hex'),
    kind: 'PURCHASE', amount: 50, date, confirmedAt: new Date('2026-11-10Z')
  } });
  const reconciliation = await tx.bankReconciliation.create({ data: { accountId: bank.id, month: '2026-11' } });
  async function linkBank(description: string, confirmedAt: string, otherAccountId?: number, expenseCategory?: number) {
    const transaction = await tx.financialTransaction.create({ data: { companyId, createdBy: userId,
      toAccountId: expenseCategory ? null : bank.id, fromAccountId: expenseCategory ? bank.id : otherAccountId,
      type: expenseCategory ? 'EXPENSE' : otherAccountId ? 'TRANSFER' : 'INCOME', categoryId: expenseCategory,
      amount: 20, date, description } });
    const item = await tx.bankStatementItem.create({ data: { accountId: bank.id, identityKey: randomUUID(), date,
      amount: expenseCategory ? -20 : 20, description: alternate, normalizedDescription: 'CAFE 010 A B' } });
    const group = await tx.bankReconciliationGroup.create({ data: { reconciliationId: reconciliation.id, createdBy: userId,
      createdAt: new Date(confirmedAt), items: { create: { itemId: item.id } }, transactions: { create: {
        accountId: bank.id, originalTransactionId: transaction.id, transactionId: transaction.id, snapshot: {}
      } } } });
    await tx.bankStatementItem.update({ where: { id: item.id }, data: { activeGroupId: group.id } });
    return { item, group, transaction };
  }
  const load = (sources = [raw]) => loadReconciliationDescriptionSuggestions({ companyId, userId, sourceDescriptions: sources, existingTx: tx });
  const history = (sourceDescriptions = [raw]) => loadConfirmedExpenseHistory({
    companyId, userId, sourceDescriptions, existingTx: tx
  });
  const linkExpense = (description: string, category: number) => linkBank(description, '2026-11-23Z', undefined, category);
  return { userId, companyId, membership, grant, card, bank, hidden, expense, linkBank, linkExpense, load, history };
}

// Roll back synthetic workspaces even on assertion failures. No fixture survives into another test suite.
async function check(run: (tx: Prisma.TransactionClient) => Promise<void>) {
  const rollback = new Error('rollback fixture');
  try {
    await db.$transaction(async tx => { await run(tx); throw rollback; }, { timeout: 20000 });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

afterAll(() => db.$disconnect());

it('combines confirmed card and bank names without multiplying equivalent labels or voting for a category on a tie', () => check(async tx => {
  const f = await fixture(tx);
  const category = (name: string) => tx.financialCategory.create({ data: { companyId: f.companyId, name, type: 'EXPENSE' } });
  const a = await category('Alimentação'), b = await category('Outras');
  await tx.financialTransaction.update({ where: { id: f.expense.id }, data: { categoryId: a.id } });
  expect(await f.history()).toEqual(new Map());
  const first = await f.linkExpense('Descricao DO Cartao', b.id);
  await f.linkBank('Recebimento', '2026-11-24Z');
  await f.linkBank('Transferência', '2026-11-24Z', f.hidden.id);
  const result = await f.history([raw, raw, alternate, 'Café-011 A&B', 'Cafe 010 A+B', '']);
  expect(result.size).toBe(2);
  expect(result.get(alternate)).toEqual(result.get(raw));
  const pair = result.get(raw)!;
  expect(pair).toMatchObject({ description: first.transaction.description, count: 2, total: 2,
    categoryId: null, categoryCount: 0, reason: expect.stringContaining('contas e cartões') });
  expect(sameHistoryDescription(pair.description, f.expense.description)).toBe(true);
  expect(sameHistoryDescription('Loja 12', 'Loja 13')).toBe(false);
  expect(sameHistoryDescription('A&B', 'A+B')).toBe(false);
  await f.linkExpense(f.expense.description, a.id);
  const three = (await f.history()).get(raw)!;
  expect(three).toMatchObject({ count: 3, total: 3, categoryId: a.id, categoryCount: 2 });
  expect(three.weight).toBeGreaterThan(pair.weight);
  await f.linkExpense('Outro nome', b.id);
  const mixed = (await f.history()).get(raw)!;
  expect(mixed).toMatchObject({ count: 3, total: 4, categoryId: a.id, categoryCount: 2 });
  expect(mixed.weight).toBeLessThan(three.weight);
  await f.linkExpense('Outro nome', b.id);
  expect(await f.history()).toEqual(new Map());
}));

it('drops stale, grouped, undone and inaccessible evidence immediately', () => check(async tx => {
  const f = await fixture(tx);
  const category = await tx.financialCategory.create({ data: { companyId: f.companyId, name: 'Compras' } });
  const { group, transaction } = await f.linkExpense(f.expense.description, category.id);
  expect((await f.history()).get(raw)?.count).toBe(2);
  const extra = await tx.bankStatementItem.create({ data: { accountId: f.bank.id, identityKey: randomUUID(), date,
    amount: -20, description: raw, normalizedDescription: 'CAFE 010 A B', activeGroupId: group.id } });
  await tx.bankReconciliationGroupItem.create({ data: { groupId: group.id, itemId: extra.id } });
  expect(await f.history()).toEqual(new Map());
  await tx.bankStatementItem.delete({ where: { id: extra.id } });
  await tx.bankReconciliationGroup.update({ where: { id: group.id }, data: { status: 'UNDONE' } });
  expect(await f.history()).toEqual(new Map());
  await tx.bankReconciliationGroup.update({ where: { id: group.id }, data: { status: 'CONFIRMED' } });
  await tx.financialTransaction.update({ where: { id: transaction.id }, data: { description: 'Corrigido' } });
  expect(await f.history()).toEqual(new Map());
  await tx.financialTransaction.update({ where: { id: transaction.id }, data: { description: f.expense.description } });
  await tx.financialTransaction.update({ where: { id: f.expense.id }, data: { amount: 51 } });
  expect(await f.history()).toEqual(new Map());
  await tx.financialTransaction.update({ where: { id: f.expense.id }, data: { amount: 50 } });
  expect((await f.history()).size).toBe(1);
  await tx.userFinancialAccountAccess.deleteMany({ where: { userId: f.userId, financialAccountId: f.card.id } });
  expect(await f.history()).toEqual(new Map());
  await f.linkExpense(f.expense.description, category.id);
  expect((await f.history()).get(raw)).toMatchObject({ count: 2, total: 2, reason: expect.stringContaining('(contas)') });
  await tx.userAppGrant.update({ where: { id: f.grant.id }, data: { granted: false } });
  expect(await f.history()).toEqual(new Map());
}));

it('counts only visible expenses with the full description and breaks ties by most recent use', () => check(async tx => {
  const { companyId, userId, bank, card, hidden, grant } = await fixture(tx);
  const createCategory = (name: string) => tx.financialCategory.create({ data: { companyId, name, type: 'EXPENSE' } });
  const first = await createCategory('Transporte');
  const second = await createCategory('Viagens');
  const label = 'Estacionamento da Praça';
  const load = () => loadExpenseCategoriesByDescription({
    companyId, userId, descriptions: [label, label.toUpperCase(), label, 'Estacionamento'], existingTx: tx
  });
  const expense = { companyId, createdBy: userId, fromAccountId: bank.id, type: 'EXPENSE' as const,
    categoryId: first.id, description: label, amount: 10, date };
  await tx.financialTransaction.createMany({ data: [
    expense,
    { ...expense, categoryId: second.id, date: new Date('2026-11-02Z'), fromAccountId: card.id },
    { ...expense, description: label + ' central' },
    { ...expense, fromAccountId: hidden.id },
    { ...expense, toAccountId: hidden.id },
    { ...expense, archivedAt: date },
    { ...expense, status: 'CANCELED' },
    { ...expense, type: 'INCOME' },
    { ...expense, entryKind: 'BALANCE_ADJUSTMENT' },
    { ...expense, categoryId: null }
  ] });
  const tied = await load();
  expect(tied.size).toBe(2);
  expect(tied.get(label)).toMatchObject({ categoryId: second.id, descriptionFrequency: 1 });
  expect(tied.get(label.toUpperCase())).toEqual(tied.get(label));
  await tx.financialTransaction.create({ data: { ...expense, description: '  ' + label.toLowerCase() + '  ' } });
  expect((await load()).get(label)).toMatchObject({ categoryId: first.id, descriptionFrequency: 2 });
  await tx.userFinancialAccountAccess.deleteMany({ where: { userId, financialAccountId: bank.id } });
  expect((await load()).get(label)).toMatchObject({ categoryId: second.id, descriptionFrequency: 1 });
  await tx.userAppGrant.update({ where: { id: grant.id }, data: { granted: false } });
  expect(await load()).toEqual(new Map());
}));

it('selects the latest visible explicit decision in either module and drops undone or ambiguous links', () => check(async tx => {
  const f = await fixture(tx);
  const sources = [raw, alternate, 'Café-011 A&B', 'Café-010 A+B', ''];
  const options = (text: string) => new Map([[raw, text], [alternate, text]]);
  const bank = await f.linkBank('Descrição bancária', '2026-11-16Z');
  expect(await f.load(sources)).toEqual(options('Descrição bancária'));
  await tx.creditCardDescriptionHistory.update({ where: { transactionId: f.expense.id }, data: { confirmedAt: new Date('2026-11-17Z') } });
  expect(await f.load(sources)).toEqual(options('Descrição do cartão'));
  await tx.creditCardDescriptionHistory.update({ where: { transactionId: f.expense.id }, data: { confirmedAt: null } });
  expect(await f.load(sources)).toEqual(options('Descrição bancária'));
  const secondItem = await tx.bankStatementItem.create({ data: { accountId: f.bank.id, identityKey: randomUUID(), date,
    amount: 20, description: 'Outro estabelecimento', normalizedDescription: 'OUTRO ESTABELECIMENTO', activeGroupId: bank.group.id } });
  await tx.bankReconciliationGroupItem.create({ data: { groupId: bank.group.id, itemId: secondItem.id } });
  expect(await f.load(sources)).toEqual(options('Descrição do cartão'));
  await tx.bankStatementItem.delete({ where: { id: secondItem.id } });
  await tx.bankReconciliationGroup.update({ where: { id: bank.group.id }, data: { status: 'UNDONE' } });
  expect(await f.load(sources)).toEqual(options('Descrição do cartão'));
  await tx.financialTransaction.update({ where: { id: f.expense.id }, data: { archivedAt: date } });
  expect(await f.load(sources)).toEqual(new Map());
}));

it('requires Cash membership, feature and account grants, including the other side of a transfer', () => check(async tx => {
  const f = await fixture(tx);
  await f.linkBank('Conta sem acesso', '2026-11-20Z', f.hidden.id);
  expect((await f.load()).get(raw)).toBe('Descrição do cartão');
  await tx.userFinancialAccountAccess.deleteMany({ where: { userId: f.userId, financialAccountId: f.bank.id } });
  expect((await f.load()).get(raw)).toBe('Descrição do cartão');
  await tx.userCompany.update({ where: { id: f.membership.id }, data: { manageFinancialAccounts: false } });
  expect(await f.load()).toEqual(new Map());
  await tx.userCompany.update({ where: { id: f.membership.id }, data: { role: 'SUPERUSER' } });
  expect((await f.load()).get(raw)).toBe('Conta sem acesso');
  await tx.userAppGrant.update({ where: { id: f.grant.id }, data: { granted: false } });
  expect(await f.load()).toEqual(new Map());
  await tx.userAppGrant.update({ where: { id: f.grant.id }, data: { granted: true } });
  await tx.userCompany.delete({ where: { id: f.membership.id } });
  expect(await f.load()).toEqual(new Map());
}));

it('does not cross workspaces even for a user who manages accounts in both', () => check(async tx => {
  const f = await fixture(tx);
  const category = await tx.financialCategory.create({ data: { companyId: f.companyId, name: 'Compras' } });
  await f.linkExpense(f.expense.description, category.id);
  expect((await f.history()).get(raw)?.count).toBe(2);
  const other = await tx.company.create({ data: { name: 'Other workspace', code: 75813925 } });
  await tx.userCompany.create({ data: { companyId: other.id, userId: f.userId, role: 'SUPERUSER' } });
  await tx.companyAppEntitlement.create({ data: { appId: f.grant.appId, companyId: other.id } });
  await tx.userAppGrant.create({ data: { appId: f.grant.appId, companyId: other.id, userId: f.userId } });
  expect(await loadReconciliationDescriptionSuggestions({
    companyId: other.id, userId: f.userId, sourceDescriptions: [raw], existingTx: tx
  })).toEqual(new Map());
  expect(await loadConfirmedExpenseHistory({
    companyId: other.id, userId: f.userId, sourceDescriptions: [raw], existingTx: tx
  })).toEqual(new Map());
  expect((await f.load()).get(raw)).toBe('Descrição do cartão');
}));
