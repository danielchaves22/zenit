import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import express from 'express';
import financialRoutes from '../../src/routes/financial.routes';
import Bank, { BankContext } from '../../src/services/bank-reconciliation.service';
import { PluggyAccount, PluggyClient, PluggyMovement } from '../../src/services/pluggy-client';
import { previewStatement, importStatement } from '../../src/services/open-finance-statement';
import { checkBalance, linkAccount, listLinks, options, unlink } from '../../src/services/open-finance-access';
import { bradescoOfx, nubankCsv } from '../fixtures/bank-statements';

jest.mock('../../src/services/cache.service', () => ({
  __esModule: true,
  default: {
    invalidatePattern: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    getAccountBalanceKey: (id: number) => String(id)
  }
}));

const db = new PrismaClient();
const month = '2026-08';
const source: PluggyAccount = {
  id: 'account-1',
  itemId: 'item-1',
  name: 'Conta corrente',
  bankName: 'Nubank',
  bankCode: '260',
  number: '12345-6',
  type: 'CHECKING',
  currency: 'BRL'
};
const movement = (id: string, values: Partial<PluggyMovement> = {}): PluggyMovement => ({
  id,
  providerId: 'bank-' + id,
  date: '2026-08-19',
  amount: '-15.00',
  description: 'PADARIA CENTRO',
  descriptionRaw: 'PIX * PADARIA CENTRO',
  merchant: 'Padaria',
  categoryId: 'food',
  category: 'Alimentação',
  operationType: 'PIX',
  balance: null,
  ...values
});
const previousEnv = { ...process.env };
let c: BankContext, categoryId: number, otherId: number;
let rows: PluggyMovement[];
const accounts = jest.spyOn(PluggyClient.prototype, 'listAccounts');
const balance = jest.spyOn(PluggyClient.prototype, 'getBalance');
const movements = jest.spyOn(PluggyClient.prototype, 'getTransactions');

beforeAll(async () => {
  const company = await db.company.create({
    data: { name: 'Teste Passport', code: Number('7' + String(Date.now()).slice(-7)) }
  });
  const user = await db.user.create({
    data: { name: 'Teste', email: 'passport-' + Date.now() + '@test.invalid', password: 'test', role: 'ADMIN' }
  });
  const userId = user.id,
    companyId = company.id;
  await db.userCompany.create({ data: { userId, companyId, role: 'ADMIN' } });
  const app = await db.ecosystemApp.upsert({
    where: { appKey: 'ZENIT_CASH' },
    update: { isActive: true },
    create: { appKey: 'ZENIT_CASH', name: 'Cash' }
  });
  await db.companyAppEntitlement.create({ data: { companyId, appId: app.id } });
  await db.userAppGrant.create({ data: { userId, companyId, appId: app.id } });
  const account = await db.financialAccount.create({
    data: {
      companyId,
      name: 'Conta',
      bankCode: 'NUBANK',
      type: 'CHECKING',
      accountNumber: '0012345-6',
      balance: 100,
      allowNegativeBalance: true
    }
  });
  otherId = (await db.financialAccount.create({ data: { companyId, name: 'Outra', type: 'CHECKING' } })).id;
  categoryId = (await db.financialCategory.create({ data: { companyId, type: 'EXPENSE', name: 'Padaria' } })).id;
  c = { userId, companyId, role: 'ADMIN', accountId: account.id };
  Object.assign(process.env, {
    PLUGGY_CLIENT_ID: 'client-test',
    PLUGGY_CLIENT_SECRET: 'test-only',
    PLUGGY_USER_ID: String(userId),
    PLUGGY_COMPANY_ID: String(companyId),
    PLUGGY_ITEM_IDS: source.itemId
  });
});

afterAll(async () => {
  process.env = previousEnv;
  jest.restoreAllMocks();
  if (c) {
    const { companyId, userId } = c;
    await db.financialTransaction.deleteMany({ where: { companyId } });
    await db.userAppGrant.deleteMany({ where: { companyId } });
    await db.companyAppEntitlement.deleteMany({ where: { companyId } });
    await db.userCompany.deleteMany({ where: { companyId } });
    await db.company.delete({ where: { id: companyId } });
    await db.user.delete({ where: { id: userId } });
  }
  await db.$disconnect();
});

beforeEach(async () => {
  await db.cashOpenFinanceLink.deleteMany({ where: { companyId: c.companyId } });
  await db.bankReconciliation.deleteMany({ where: { accountId: c.accountId } });
  await db.bankStatementItem.deleteMany({ where: { accountId: c.accountId } });
  await db.bankStatementImport.deleteMany({ where: { accountId: c.accountId } });
  await db.financialTransaction.deleteMany({ where: { companyId: c.companyId } });
  await db.financialAccount.update({ where: { id: c.accountId }, data: { balance: 100, isActive: true } });
  rows = [movement('m1', { balance: '85.00' })];
  accounts.mockReset().mockResolvedValue([source]);
  balance
    .mockReset()
    .mockResolvedValue({ amount: '85.00', source: 'CACHED', updatedAt: null, blocked: null, invested: null });
  movements.mockReset().mockImplementation(async () => rows);
});
async function connect() {
  const [a] = (await options(c)).accounts;
  return linkAccount(c, a.key);
}
async function importNew() {
  const preview = await previewStatement(c, month);
  return importStatement(
    c,
    month,
    preview.token,
    preview.movements.filter((i) => i.status === 'NEW').map((i) => i.id)
  );
}
const local = () => db.financialAccount.findUniqueOrThrow({ where: { id: c.accountId } });

it('hides Passport from other users, workspaces and apps before making any remote call', async () => {
  const other = { ...c, userId: c.userId + 1 };
  await expect(listLinks(other)).resolves.toEqual({ enabled: false, links: [] });
  await expect(options(other)).rejects.toMatchObject({ status: 403 });
  await expect(options({ ...c, companyId: c.companyId + 1 })).rejects.toMatchObject({ status: 403 });
  await expect(options({ ...c, accountId: 2147483647 })).rejects.toMatchObject({ status: 403 });
  const app = express();
  app.use(express.json());
  app.use(
    '/financial',
    (req, _res, next) => {
      req.user = { ...c, role: 'ADMIN', appKey: req.headers['x-other'] ? 'ZENIT_BIZZ' : 'ZENIT_CASH' };
      next();
    },
    financialRoutes
  );
  const path = '/financial/open-finance';
  await request(app)
    .get(path + '/links')
    .set('x-other', 'yes')
    .expect(403);
  await request(app)
    .get(path + '/links')
    .expect('Cache-Control', /no-store/)
    .expect(200, { enabled: true, links: [] });
  const base = path + '/accounts/' + c.accountId;
  await request(app)
    .post(base + '/link')
    .send({ key: 'account-1' })
    .expect(400);
  expect(accounts).not.toHaveBeenCalled();
  const { body } = await request(app)
    .post(base + '/options')
    .send({})
    .expect(200);
  expect(JSON.stringify(body)).not.toMatch(/12345|account-1|item-1|test-only/);
  await request(app)
    .post(base + '/link')
    .send({ key: body.accounts[0].key })
    .expect(200);
  await request(app)
    .post(base + '/balance')
    .send({})
    .expect(200);
  await request(app)
    .post(base + '/preview')
    .send({ month: '2026-13' })
    .expect(400);
  const result = await request(app)
    .post(base + '/preview')
    .send({ month })
    .expect(200);
  const ids = result.body.movements.map((m: { id: string }) => m.id);
  await request(app)
    .post(base + '/import')
    .send({ month, ids, token: result.body.token, amount: 10 })
    .expect(400);
  await request(app)
    .post(base + '/import')
    .send({ month, ids, token: result.body.token })
    .expect(200);
  await request(app)
    .delete(base + '/link')
    .expect(200);
});

it('checks number and bank, prevents duplicate bindings and never changes a Cash balance', async () => {
  accounts
    .mockResolvedValueOnce([{ ...source, number: '999' }])
    .mockResolvedValueOnce([{ ...source, number: '999' }]);
  await expect(connect()).rejects.toThrow('diverge');
  await expect(connect()).resolves.toMatchObject({ bankName: 'Nubank', balance: null });
  await expect(checkBalance(c)).resolves.toMatchObject({
    cashBalance: '100.00',
    difference: '-15.00',
    source: 'CACHED'
  });
  expect(balance).toHaveBeenCalledWith(source.id, source.itemId);
  expect((await local()).balance.toFixed(2)).toBe('100.00');
  expect((await listLinks(c)).links[0].balance).toMatchObject({ amount: '85.00' });
  const other = { ...c, accountId: otherId };
  const option = (await options(other)).accounts[0];
  expect(option.linked).toBe(true);
  await expect(linkAccount(other, option.key)).rejects.toMatchObject({ code: 'P2002' });
  await db.financialAccount.update({ where: { id: c.accountId }, data: { isActive: false } });
  await expect(checkBalance(c)).rejects.toThrow('ativa');
  await unlink(c);
  expect((await listLinks(c)).links).toHaveLength(0);
});

it('previews without persistence, rechecks the selection and imports exactly once without posting', async () => {
  await connect();
  const first = await previewStatement(c, month);
  expect(first).toMatchObject({ debits: '-15.00', closingBalance: '85.00', balanceDate: '2026-08-19' });
  const ids = first.movements.map((i) => i.id);
  expect(await db.bankStatementItem.count({ where: { accountId: c.accountId } })).toBe(0);
  rows[0].amount = '-19.00';
  await expect(importStatement(c, month, first.token, ids)).rejects.toMatchObject({ status: 409 });
  rows[0].amount = '-15.00';
  await expect(importStatement(c, month, first.token, ids)).resolves.toMatchObject({ created: 1 });
  await expect(importStatement(c, month, first.token, ids)).resolves.toMatchObject({ created: 0, reused: 1 });
  expect((await Bank.load(c, month)).items[0].openFinance).toMatchObject({
    category: 'Alimentação',
    descriptionRaw: rows[0].descriptionRaw
  });
  expect(await db.financialTransaction.count({ where: { companyId: c.companyId } })).toBe(0);
  expect((await local()).balance.toFixed(2)).toBe('100.00');
  expect(await Bank.diagnostics(c, month)).toMatchObject({ difference: '-15.00' });
  await unlink(c);
  await expect(previewStatement(c, month)).rejects.toMatchObject({ status: 409 });
  expect((await Bank.load(c, month)).items).toHaveLength(1);
});

it('distinguishes native IDs and ambiguous file rows, protects closed months and stale links', async () => {
  await connect();
  const data = nubankCsv([['19/08/2026', '-15.00', 'bank-m1', 'Padaria']]).toString('base64');
  await Bank.import(c, month, data, 'anterior.csv');
  rows.push(movement('m2'), movement('m3', { amount: '30.00' }));
  const preview = await previewStatement(c, month);
  expect(preview.movements.map((i) => i.status)).toEqual(['EXISTING', 'REVIEW', 'NEW']);
  const ids = [preview.movements[2].id];
  await unlink(c);
  await connect();
  await expect(importStatement(c, month, preview.token, ids)).rejects.toMatchObject({ status: 409 });
  await db.bankReconciliation.updateMany({ where: { accountId: c.accountId }, data: { status: 'COMPLETED' } });
  await expect(importNew()).rejects.toThrow('Reabra');
  expect(await db.bankStatementItem.count({ where: { accountId: c.accountId } })).toBe(1);
});

it('suggests only confirmed choices, follows corrections and forgets undone matches', async () => {
  await connect();
  await importNew();
  const item = (await Bank.load(c, month)).items[0];
  const created = await Bank.create(c, month, {
    itemIds: [item.id],
    description: 'Pão do dia',
    categoryId,
    effectiveDate: '2026-08-19'
  });
  rows = [movement('m2', { date: '2026-08-20' })];
  await importNew();
  const target = (await Bank.load(c, month)).items[1];
  await expect(Bank.suggestCreateDescription(c, month, target.id)).resolves.toEqual({
    suggestedDescription: 'Pão do dia',
    suggestedCategoryId: categoryId,
    suggestionCount: 1
  });
  await db.financialTransaction.update({
    where: { id: created.transactionId },
    data: { description: 'Café da manhã' }
  });
  expect((await Bank.suggestCreateDescription(c, month, target.id)).suggestedDescription).toBe('Café da manhã');
  await Bank.undo(c, month, created.groupId, 'Desfazer exemplo do teste');
  expect((await Bank.suggestCreateDescription(c, month, target.id)).suggestedDescription).toBeNull();
});

it('refuses a file for a different bank even before the first API import', async () => {
  await connect();
  const file = bradescoOfx.toString('base64');
  await expect(Bank.preview(c, month, file)).rejects.toThrow('banco vinculado');
  await expect(Bank.import(c, month, file, 'outro.ofx')).rejects.toThrow('banco vinculado');
  expect(await db.bankStatementImport.count({ where: { accountId: c.accountId } })).toBe(0);
});

it('reuses a bank ID when a file comes later and asks before adding a possible duplicate', async () => {
  await connect();
  await importNew();
  const exact = nubankCsv([['19/08/2026', '-15.00', 'bank-m1', 'Descrição alternativa']]).toString('base64');
  expect((await Bank.preview(c, month, exact)).existing).toBe(1);
  expect(await Bank.import(c, month, exact, 'mes.csv')).toMatchObject({ created: 0, reused: 1 });
  const similar = nubankCsv([['19/08/2026', '-15.00', 'outro', 'Descrição parecida']]).toString('base64');
  const preview = await Bank.preview(c, month, similar);
  expect(preview.overlap?.conflicts).toHaveLength(1);
  await expect(Bank.import(c, month, similar, 'novo.csv')).rejects.toThrow('Open Finance');
  expect(await Bank.import(c, month, similar, 'novo.csv', preview.overlap!.token)).toMatchObject({ created: 1 });
  expect((await Bank.load(c, month)).total).toBe(2);
});

it('checks the account digit, prevents mixing histories after unlinking and respects a revoked user grant', async () => {
  accounts
    .mockResolvedValueOnce([{ ...source, number: '12345-9' }])
    .mockResolvedValueOnce([{ ...source, number: '12345-9' }]);
  await expect(connect()).rejects.toThrow('diverge');
  await connect();
  await importNew();
  await unlink(c);
  accounts.mockResolvedValue([{ ...source, id: 'different' }]);
  await expect(connect()).rejects.toThrow('outra conta');
  const where = { userId_companyId: { companyId: c.companyId, userId: c.userId } };
  try {
    await db.userCompany.update({ where, data: { role: 'USER', manageFinancialAccounts: false } });
    await expect(options(c)).rejects.toMatchObject({ status: 403 });
    await expect(listLinks(c)).rejects.toMatchObject({ status: 403 });
  } finally {
    await db.userCompany.update({ where, data: { role: 'ADMIN' } });
  }
});
