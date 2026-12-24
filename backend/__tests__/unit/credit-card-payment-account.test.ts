import { FinancialAccount, Prisma } from '@prisma/client';
import prisma from '../../src/lib/prisma';
import FinancialAccountService from '../../src/services/financial-account.service';
import { createAccountSchema, updateAccountSchema } from '../../src/validators/financial-account.validator';

jest.mock('../../src/lib/prisma', () => ({
  __esModule: true,
  default: {
    financialAccount: {
      findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(),
      update: jest.fn(), create: jest.fn()
    }
  }
}));
jest.mock('../../src/services/cache.service', () => ({
  __esModule: true, default: { getAccountBalanceKey: jest.fn(), del: jest.fn() }
}));
jest.mock('../../src/services/bank.service', () => ({
  __esModule: true, default: { resolveLinkedBank: jest.fn().mockResolvedValue({}) }
}));

const actor = { userId: 2, role: 'USER' };
const card = {
  name: 'Meu cartão', type: 'CREDIT_CARD' as const, companyId: 7, creditLimit: 1000,
  statementClosingDay: 10, statementDueDay: 17, creditCardPaymentAccountId: 31
};
const stored = {
  ...card, id: 10, creditLimit: new Prisma.Decimal(1000), allowNegativeBalance: true
} as FinancialAccount;
const db = prisma.financialAccount;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(db.findUnique).mockResolvedValue(stored);
  jest.mocked(db.findFirst).mockResolvedValue(null);
});

it('valida a conta pagadora ativa, do espaço e permitida no cadastro do cartão', async () => {
  expect(createAccountSchema.parse(card)).toMatchObject({ creditCardPaymentAccountId: 31 });
  jest.mocked(db.findFirst).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 31 } as FinancialAccount);
  await FinancialAccountService.createAccount(card, actor);
  expect(db.findFirst).toHaveBeenLastCalledWith({
    where: {
      id: 31, companyId: 7, type: { in: ['CHECKING', 'SAVINGS'] }, purpose: 'GENERAL',
      isActive: true, userAccess: { some: { userId: 2, companyId: 7 } }
    },
    select: { id: true }
  });
  expect(db.create).toHaveBeenCalledWith({ data: expect.objectContaining({ creditCardPaymentAccountId: 31 }) });
});

it('rejeita conta inacessível e mantém a restrição por empresa até para administradores', async () => {
  await expect(FinancialAccountService.updateAccount(10, { creditCardPaymentAccountId: 32 },
    { userId: 2, role: 'ADMIN' })).rejects.toThrow('Conta pagadora indisponível');
  expect(db.findFirst).toHaveBeenCalledWith({
    where: { id: 32, companyId: 7, type: { in: ['CHECKING', 'SAVINGS'] }, purpose: 'GENERAL', isActive: true },
    select: { id: true }
  });
  expect(db.update).not.toHaveBeenCalled();
});

it('rejeita autorreferência, conta pagadora em conta comum e edição sem usuário', async () => {
  await expect(FinancialAccountService.updateAccount(10, { creditCardPaymentAccountId: 10 }, actor)).rejects.toThrow('Conta pagadora');
  await expect(FinancialAccountService.createAccount({ ...card, type: 'CHECKING' }, actor)).rejects.toThrow('Conta pagadora');
  await expect(FinancialAccountService.updateAccount(10, { creditCardPaymentAccountId: 32 })).rejects.toThrow('Conta pagadora');
  expect(db.create).not.toHaveBeenCalled();
  expect(db.update).not.toHaveBeenCalled();
});

it('distingue edição parcial de remoção explícita e preserva o limite do cartão', async () => {
  const clear = updateAccountSchema.parse({ creditCardPaymentAccountId: null });
  expect(clear).toEqual({ creditCardPaymentAccountId: null });
  await FinancialAccountService.updateAccount(10, clear, actor);
  expect(db.update).toHaveBeenCalledWith({
    where: { id: 10 }, data: expect.objectContaining({ creditCardPaymentAccountId: null })
  });
  expect(Number(jest.mocked(db.update).mock.calls[0][0].data.creditLimit)).toBe(1000);
  await FinancialAccountService.updateAccount(10, { cardColor: '#000000' }, actor);
  expect(db.update).toHaveBeenLastCalledWith({
    where: { id: 10 }, data: expect.objectContaining({ creditCardPaymentAccountId: undefined })
  });
});

it('omite o ID da conta pagadora para quem só tem acesso ao cartão', async () => {
  jest.mocked(db.findMany).mockResolvedValue([stored]);
  const cards = await FinancialAccountService.listAccounts({ companyId: 7, accountIds: [10] });
  expect(cards[0].creditCardPaymentAccountId).toBeNull();
});
