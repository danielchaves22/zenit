import express from 'express';
import request from 'supertest';
import { hash } from '../../src/services/bank-statement-parser';
import { PluggyAccount, PluggyBill, PluggyCardMovement, PluggyClient } from '../../src/services/pluggy-client';
import { cardOptions, linkAccount, listLinks, requireCardLink } from '../../src/services/open-finance-access';
import { cardMovementKey, listCardBills, readCardBill } from '../../src/services/open-finance-card';
import { fetchProvisionalSnapshot, snapshotFromBill, verifyCardSnapshot } from '../../src/services/credit-card-open-finance-snapshot';
import routes from '../../src/routes/open-finance.routes';

jest.mock('../../src/lib/prisma', () => ({
  __esModule: true,
  default: {
    $transaction: jest.fn(), $queryRaw: jest.fn(),
    userCompany: { findUnique: jest.fn() },
    financialAccount: { findFirst: jest.fn() },
    cashOpenFinanceConnection: { findFirst: jest.fn(), findMany: jest.fn() },
    cashOpenFinanceLink: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn() },
    creditCardReconciliationSession: { findFirst: jest.fn() },
    creditCardReconciliationItem: { findMany: jest.fn() }
  }
}));
jest.mock('../../src/services/financial-transaction.service', () => ({}));
jest.mock('../../src/services/open-finance-statement', () => ({ importStatement: jest.fn(), previewStatement: jest.fn() }));

const db = jest.requireMock('../../src/lib/prisma').default;
const owner = { companyId: 11, userId: 22, accountId: 33, role: 'ADMIN' };
const account = {
  id: owner.accountId, companyId: owner.companyId, purpose: 'GENERAL', isActive: true,
  type: 'CREDIT_CARD', accountNumber: 'final 0432', bankCode: 'CAIXA_ECONOMICA_FEDERAL'
};
const connection = { id: 44, itemId: 'item-caixa', bankName: 'Caixa Econômica Federal', _count: { links: 1 } };
const remote: PluggyAccount = {
  id: 'card-secret', itemId: connection.itemId, name: 'VISA 9999 8888 7777 0432', type: 'CREDIT_CARD',
  bankCode: '104', bankName: connection.bankName, currency: 'BRL', number: '0432'
};
const link = {
  id: 55, accountId: owner.accountId, companyId: owner.companyId, userId: owner.userId,
  itemId: connection.itemId, remoteAccountId: remote.id, bankName: connection.bankName, maskedNumber: '•••• 0432'
};
const bill: PluggyBill = { id: 'private-bill-id', dueDate: '2026-11-10', totalAmount: '120.40' };
const purchase: PluggyCardMovement = {
  id: 'private-movement-id', providerId: 'private-bank-id', description: 'Compra', date: '2026-10-12',
  amount: '120.40', status: 'POSTED', type: 'DEBIT', billId: bill.id,
  installmentNumber: null, totalInstallments: null, purchaseDate: null, category: 'Mercado', categoryId: '123',
  descriptionRaw: 'Compra original', operationType: 'OUTROS', balance: null, merchant: null
};
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { ...owner, role: 'ADMIN', appKey: req.headers['x-other'] ? 'ZENIT_BIZZ' : 'ZENIT_CASH' };
  next();
});
app.use(routes);
const env = process.env;
const cards = jest.spyOn(PluggyClient.prototype, 'listAccounts');
const statement = jest.spyOn(PluggyClient.prototype, 'getCardStatement');
beforeAll(() => {
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External calls are forbidden'));
  process.env = { ...env, PLUGGY_USER_ID: '22', PLUGGY_COMPANY_ID: '11',
    PLUGGY_CLIENT_ID: 'test-client', PLUGGY_CLIENT_SECRET: 'test-secret' };
});
beforeEach(() => {
  jest.clearAllMocks();
  db.$transaction.mockImplementation((run: unknown[] | ((client: typeof db) => unknown)) =>
    typeof run === 'function' ? run(db) : Promise.all(run));
  db.userCompany.findUnique.mockResolvedValue({ role: 'ADMIN' });
  db.financialAccount.findFirst.mockResolvedValue(account);
  db.cashOpenFinanceLink.findFirst.mockResolvedValue(link);
  db.cashOpenFinanceLink.findMany.mockResolvedValue([]);
  db.cashOpenFinanceLink.create.mockResolvedValue(link);
  db.cashOpenFinanceConnection.findMany.mockResolvedValue([connection]);
  db.cashOpenFinanceConnection.findFirst.mockResolvedValue(connection);
  db.creditCardReconciliationSession.findFirst.mockResolvedValue(null);
  db.creditCardReconciliationItem.findMany.mockResolvedValue([]);
  cards.mockResolvedValue([remote]);
  statement.mockImplementation(async (_accountId, _itemId, matcher) => ({
    bills: [bill], selected: matcher && [bill].find(matcher),
    movements: matcher ? [purchase] : [{ ...purchase, status: 'PENDING', billId: null }]
  }));
});
afterAll(() => { jest.restoreAllMocks(); process.env = env; });

it('lista apenas cartões da conexão escolhida, sem números completos, e mantém o vínculo separado da conta pagadora', async () => {
  const { body } = await request(app).post('/card-options').send({ connectionId: 44 }).expect(200);
  expect(db.cashOpenFinanceConnection.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId: 22, companyId: 11, id: 44 }
  }));
  expect(cards).toHaveBeenCalledWith('CREDIT');
  expect(JSON.stringify(body)).not.toMatch(/card-secret|9999|item-caixa|test-secret/);
  expect(body.accounts).toEqual([expect.objectContaining({
    connectionId: 44, type: 'CREDIT_CARD', maskedNumber: '•••• 0432', linked: false
  })]);
  const { key } = body.accounts[0];
  const { body: result } = await request(app).post('/accounts/33/link').send({ key, connectionId: 44 }).expect(200);
  expect(result).toMatchObject({ type: 'CREDIT_CARD', active: true, connectionId: 44, accountId: 33, balance: null });
  const data = db.cashOpenFinanceLink.create.mock.calls[0][0].data;
  expect(data).toMatchObject({ accountId: 33, remoteAccountId: remote.id, itemId: connection.itemId });
  db.cashOpenFinanceLink.findMany.mockResolvedValue([{ ...link, ...data, account: { ...account, creditCardPaymentAccountId: 88 }, connection }]);
  expect((await listLinks(owner)).links[0]).toMatchObject({ type: 'CREDIT_CARD', active: true });
  expect((await cardOptions(owner, 44)).accounts[0].linked).toBe(true);
  db.cashOpenFinanceLink.findMany.mockResolvedValue([{ ...link, ...data, account: { ...account, accountNumber: '1234' }, connection }]);
  expect((await listLinks(owner)).links[0]).toMatchObject({ active: false });
});

it('recusa conflitos de exclusividade, emissor, final do cartão e histórico anterior sem sobrescrever o vínculo', async () => {
  const { key } = (await cardOptions(owner, 44)).accounts[0];
  for (const mismatch of [{ bankCode: 'NUBANK' }, { accountNumber: '4321' }]) {
    db.financialAccount.findFirst.mockResolvedValue({ ...account, ...mismatch });
    await expect(linkAccount(owner, key, 44)).rejects.toThrow('diverge');
  }
  db.financialAccount.findFirst.mockResolvedValue(account);
  db.creditCardReconciliationSession.findFirst.mockResolvedValueOnce({ id: 123 });
  await expect(linkAccount(owner, key, 44)).rejects.toThrow('outro cartão');
  expect(db.creditCardReconciliationSession.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { accountId: 33, openFinanceAccountKey: { not: hash(remote.id) } }
  }));
  expect(db.cashOpenFinanceLink.create).not.toHaveBeenCalled();
  db.cashOpenFinanceLink.create.mockRejectedValueOnce(Object.assign(new Error('conflict'), { code: 'P2002' }));
  await request(app).post('/accounts/33/link').send({ key, connectionId: 44 }).expect(409);
});

it('não consulta outra empresa, usuário, aplicação ou conta sem acesso', async () => {
  for (const wrong of [{ ...owner, companyId: 1 }, { ...owner, userId: 1 }]) {
    await expect(listCardBills(wrong)).rejects.toMatchObject({ status: 403 });
    await expect(cardOptions(wrong, 44)).rejects.toMatchObject({ status: 403 });
  }
  await request(app).get('/accounts/33/bills').set('x-other', '1').expect(403);
  db.userCompany.findUnique.mockResolvedValueOnce({ role: 'USER', manageFinancialAccounts: false });
  await expect(listCardBills(owner)).rejects.toMatchObject({ status: 403 });
  db.userCompany.findUnique.mockResolvedValueOnce({ role: 'USER', manageFinancialAccounts: true });
  db.financialAccount.findFirst.mockResolvedValueOnce(null);
  await expect(listCardBills(owner)).rejects.toMatchObject({ status: 403 });
  expect(db.financialAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: 33, companyId: 11, userAccess: { some: { userId: 22, companyId: 11 } } }
  }));
  db.cashOpenFinanceConnection.findMany.mockResolvedValueOnce([]);
  await request(app).post('/card-options').send({ connectionId: 90 }).expect(404);
  expect(cards).not.toHaveBeenCalled();
  expect(statement).not.toHaveBeenCalled();
});

it('mantém operações de conta corrente e cartão separadas', async () => {
  await request(app).post('/accounts/33/balance').expect(400);
  await request(app).post('/accounts/33/options').expect(400);
  db.financialAccount.findFirst.mockResolvedValue({ ...account, type: 'CHECKING' });
  await request(app).get('/accounts/33/bills').expect(400);
  expect(statement).not.toHaveBeenCalled();
  expect(cards).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('só devolve chaves opacas, vencimentos, totais e a prévia sem fatura. A leitura da fatura exige a mesma origem', async () => {
  const { body } = await request(app).get('/accounts/33/bills').expect('Cache-Control', /no-store/).expect(200);
  expect(body.bills).toEqual([{ key: expect.stringMatching(/^[a-f0-9]{64}$/), dueDate: bill.dueDate, totalAmount: bill.totalAmount }]);
  expect(body.unassigned).toEqual([{
    key: expect.stringMatching(/^[a-f0-9]{64}$/), date: purchase.date, description: 'Compra', amount: '120.40', status: 'PENDING'
  }]);
  expect(JSON.stringify(body)).not.toMatch(/private-|item-caixa|card-secret/);
  const key = body.bills[0].key;
  const source = await readCardBill(owner, key);
  expect(snapshotFromBill(source).items[0].id).toBe(body.unassigned[0].key);
  expect(source).toMatchObject({ bill: body.bills[0], movements: [purchase], accountKey: hash(remote.id), linkId: link.id });
  db.cashOpenFinanceLink.findFirst.mockResolvedValue({ ...link, remoteAccountId: 'different-card' });
  await expect(readCardBill(owner, key)).rejects.toMatchObject({ status: 409 });
});

describe('conciliação provisória do cartão', () => {
  const context = { ...owner, appKey: 'ZENIT_CASH' };
  const accountKey = hash(remote.id);
  const pending: PluggyCardMovement = { ...purchase, billId: null, status: 'PENDING' };
  const refund: PluggyCardMovement = { ...pending, id: 'credit-id', type: 'CREDIT', amount: '-0.21', status: 'POSTED' };
  const key = cardMovementKey(accountKey, pending.id);
  const refundKey = cardMovementKey(accountKey, refund.id);
  const session = (data: Awaited<ReturnType<typeof fetchProvisionalSnapshot>>) => ({
    ...data, sourceType: 'OPEN_FINANCE', referenceYear: 2026, referenceMonth: 10, fileHash: hash(data.fileData)
  });
  function activity(...movements: PluggyCardMovement[]) {
    statement.mockResolvedValue({ bills: [bill], movements, selected: undefined });
  }

  it('sinaliza a referência reservada apenas no mesmo cartão, espaço e titular', async () => {
    activity(pending, refund);
    db.creditCardReconciliationItem.findMany.mockResolvedValue([
      { sourceItemId: key, session: { referenceYear: 2027, referenceMonth: 1 } }
    ]);
    const { unassigned } = await listCardBills(context);
    expect(db.creditCardReconciliationItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        sourceItemId: { in: [key, refundKey] },
        session: {
          accountId: 33, account: { companyId: 11 }, createdBy: 22, sourceType: 'OPEN_FINANCE',
          openFinanceAccountKey: accountKey, openFinanceBillKey: null
        }
      }
    }));
    expect(unassigned[0]).toMatchObject({ key, assignedReference: '01/2027' });
    expect(unassigned[1].assignedReference).toBeUndefined();
  });

  it('captura apenas os itens escolhidos e adiciona créditos sem perder compras ou somar duas vezes', async () => {
    activity(refund, pending);
    const start = await fetchProvisionalSnapshot(context, [key], 2026, 10);
    expect(start.openFinanceBillKey).toBeNull();
    expect(start.fileData.toString()).not.toMatch(/card-secret|private-|credit-id|item-caixa|billKey|dueDate/);
    expect(JSON.parse(start.fileData.toString())).toMatchObject({
      provisional: true, referenceYear: 2026, referenceMonth: 10, totalAmount: '120.40',
      items: [{ id: key, openFinance: { categoryId: '123', descriptionRaw: 'Compra original' } }]
    });
    const next = await fetchProvisionalSnapshot(context, [refundKey], 2026, 10, start.fileData);
    expect(JSON.parse(next.fileData.toString())).toMatchObject({ totalAmount: '120.19' });
    activity(pending, refund);
    const repeated = await fetchProvisionalSnapshot(context, [], 2026, 10, next.fileData);
    expect(repeated.fileData).toEqual(next.fileData);
    await expect(fetchProvisionalSnapshot(context, [key], 2026, 10, next.fileData)).rejects.toThrow('uma vez');
  });

  it('recusa seleção vazia, duplicada, já faturada, desconhecida ou de outro titular, cartão ou referência', async () => {
    const other = cardMovementKey(hash('other'), pending.id);
    const billed = cardMovementKey(accountKey, 'billed-id');
    activity(pending, { ...purchase, id: 'billed-id' });
    await expect(fetchProvisionalSnapshot({ ...context, userId: 2 }, [key], 2026, 10)).rejects.toMatchObject({ status: 403 });
    await expect(fetchProvisionalSnapshot(context, [], 2026, 10)).rejects.toMatchObject({ status: 400 });
    expect(statement).not.toHaveBeenCalled();
    for (const keys of [[key, key], [key, other], [key, billed], [refundKey]]) {
      await expect(fetchProvisionalSnapshot(context, keys, 2026, 10)).rejects.toMatchObject({ status: 409 });
    }
    const original = await fetchProvisionalSnapshot(context, [key], 2026, 10);
    await expect(fetchProvisionalSnapshot(context, [], 2026, 11, original.fileData)).rejects.toMatchObject({ status: 409 });
    db.cashOpenFinanceLink.findFirst.mockResolvedValue({ ...link, remoteAccountId: 'other-card' });
    await expect(fetchProvisionalSnapshot(context, [], 2026, 10, original.fileData)).rejects.toMatchObject({ status: 409 });
  });

  it('revalida a compra selecionada sem invalidar por novas compras não escolhidas', async () => {
    const start = await fetchProvisionalSnapshot(context, [key], 2026, 10);
    activity(refund, pending);
    await expect(verifyCardSnapshot(context, session(start), [key])).resolves.toBeUndefined();
    await expect(verifyCardSnapshot(context, session(start), [refundKey])).rejects.toMatchObject({ status: 409 });
    activity({ ...pending, amount: '120.39' });
    await expect(verifyCardSnapshot(context, session(start), [key])).rejects.toMatchObject({ status: 409 });
    const updated = await fetchProvisionalSnapshot(context, [], 2026, 10, start.fileData);
    expect(JSON.parse(updated.fileData.toString())).toMatchObject({ totalAmount: '120.39' });
    activity({ ...pending, id: 'different-id' });
    await expect(verifyCardSnapshot(context, session(start), [key])).rejects.toMatchObject({ status: 409 });
  });

  it('preserva evidência de ausentes sem permitir importá-los, mas mantém os demais disponíveis', async () => {
    activity(refund, pending);
    const start = await fetchProvisionalSnapshot(context, [key, refundKey], 2026, 10);
    activity(purchase, refund);
    const next = await fetchProvisionalSnapshot(context, [], 2026, 10, start.fileData);
    expect(JSON.parse(next.fileData.toString())).toMatchObject({
      totalAmount: '120.19', items: expect.arrayContaining([
        expect.objectContaining({ id: key, openFinance: expect.objectContaining({ unavailable: true }) })
      ])
    });
    await expect(verifyCardSnapshot(context, session(next), [key])).rejects.toMatchObject({ status: 409 });
    await expect(verifyCardSnapshot(context, session(next), [refundKey])).resolves.toBeUndefined();
    activity(pending, refund);
    const restored = await fetchProvisionalSnapshot(context, [], 2026, 10, next.fileData);
    expect(restored.fileData).toEqual(start.fileData);
  });
});

it('descarta a leitura se o vínculo foi removido ou mudou durante a consulta', async () => {
  db.cashOpenFinanceLink.findFirst.mockResolvedValueOnce(link).mockResolvedValueOnce({ ...link, id: 56 });
  await expect(listCardBills(owner)).rejects.toMatchObject({ status: 409 });
  db.cashOpenFinanceLink.findFirst.mockResolvedValueOnce(null);
  await expect(requireCardLink(owner)).rejects.toMatchObject({ status: 409 });
});
