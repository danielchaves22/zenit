import { CashOpenFinanceLink, Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { hash, normalizeDescription } from './bank-statement-parser';
import type { BankContext } from './bank-reconciliation.service';
import { PluggyAccount, PluggyClient } from './pluggy-client';

export class OpenFinanceError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

export type Owner = Omit<BankContext, 'accountId'>;

// One personal Passport must never implicitly become a shared source for all Cash tenants.
function credentials(owner: Owner) {
  const env = process.env;
  if (env.PLUGGY_USER_ID !== String(owner.userId) || env.PLUGGY_COMPANY_ID !== String(owner.companyId)) return null;
  const itemIds = [
    ...new Set(
      (env.PLUGGY_ITEM_IDS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  ];
  const clientId = env.PLUGGY_CLIENT_ID?.trim();
  const clientSecret = env.PLUGGY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || !itemIds.length || itemIds.some((id) => !/^[\w-]{1,128}$/.test(id))) return null;
  return { clientId, clientSecret, itemIds };
}

export function personalClient(owner: Owner) {
  const config = credentials(owner);
  if (!config) throw new OpenFinanceError('Open Finance indisponível para este usuário e espaço.', 403);
  return new PluggyClient(config);
}

function ownerWhere({ userId, companyId }: Owner) {
  return { userId, companyId, account: { companyId } };
}

type Account = Prisma.FinancialAccountGetPayload<{ include: { bank: true } }>;
function codeOf(value: string | null) {
  if (!value) return null;
  const code = normalizeDescription(value);
  if (/^\d+$/.test(code)) return String(Number(code));
  if (code.includes('NUBANK') || code.startsWith('NU PAGAMENTOS')) return '260';
  if (code.includes('BRADESCO')) return '237';
  return null;
}

export const bankSource = (code: string | null) =>
  code === '260' ? 'NUBANK' : code === '237' ? 'BRADESCO' : 'OPEN_FINANCE';
const digits = (number: string) => number.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
function numberMatches(left: string | null, right: string | null) {
  if (!left || !right || /[*•]/.test(left + right)) return true;
  const [a, branchA] = left.trim().split('/').reverse();
  const [b, branchB] = right.trim().split('/').reverse();
  if (branchA && branchB && digits(branchA) !== digits(branchB)) return false;
  const dvA = a.match(/-(\w)$/)?.[1],
    dvB = b.match(/-(\w)$/)?.[1];
  if (dvA && dvB && dvA.toUpperCase() !== dvB.toUpperCase()) return false;
  return digits(a) === digits(b) || digits(a.replace(/-\w$/, '')) === digits(b.replace(/-\w$/, ''));
}

function signature(a: Account) {
  return hash(JSON.stringify([a.type, a.purpose, a.bankId, a.bankCode, a.bank?.code, a.accountNumber]));
}
const remoteKey = (a: PluggyAccount) => hash(JSON.stringify([a.itemId, a.id]));
const mask = (value: string | null) => (value ? '•••• ' + value.replace(/\D/g, '').slice(-4) : null);
const remoteBank = (a: PluggyAccount) => codeOf(a.bankCode) || codeOf(a.bankName);

async function accountScope(
  { companyId, userId, role }: Owner,
  db: Prisma.TransactionClient
): Promise<Prisma.FinancialAccountWhereInput> {
  const member = await db.userCompany.findUnique({ where: { userId_companyId: { userId, companyId } } });
  const privileged = ['ADMIN', 'SUPERUSER'];
  if (!member || (!member.manageFinancialAccounts && !privileged.includes(member.role))) {
    throw new OpenFinanceError('Acesso negado ao espaço do Cash.', 403);
  }
  if (privileged.includes(member.role) && privileged.includes(role)) return { companyId };
  return { companyId, userAccess: { some: { userId, companyId } } };
}

async function cashAccount(context: BankContext, db: Prisma.TransactionClient = prisma, allowInactive = false) {
  const scope = await accountScope(context, db);
  const account = await db.financialAccount.findFirst({
    where: { ...scope, id: context.accountId },
    include: { bank: true }
  });
  if (!account) throw new OpenFinanceError('Acesso negado à conta do Cash.', 403);
  if (
    !allowInactive &&
    (!account.isActive || !['CHECKING', 'SAVINGS'].includes(account.type) || account.purpose !== 'GENERAL')
  ) {
    throw new OpenFinanceError('Escolha uma conta corrente ou poupança ativa.');
  }
  return account;
}

export async function listLinks(owner: Owner) {
  const config = credentials(owner);
  if (!config) return { enabled: false, links: [] };
  const scope = await accountScope(owner, prisma);
  const links = await prisma.cashOpenFinanceLink.findMany({
    where: { ...ownerWhere(owner), account: scope },
    include: { account: { include: { bank: true } } }
  });
  return {
    enabled: true,
    links: links.map((link) =>
      publicLink(link, config.itemIds.includes(link.itemId) && signature(link.account) === link.accountSignature)
    )
  };
}

function publicLink(link: CashOpenFinanceLink, allowed = true) {
  return {
    accountId: link.accountId,
    bankName: link.bankName,
    maskedNumber: link.maskedNumber,
    balance: allowed ? link.lastBalance : null
  };
}

export async function activeLink(context: BankContext, account: Account, db: Prisma.TransactionClient = prisma) {
  const config = credentials(context);
  if (!config || !account.isActive) return null;
  return db.cashOpenFinanceLink.findFirst({
    where: {
      ...ownerWhere(context),
      accountId: account.id,
      itemId: { in: config.itemIds },
      accountSignature: signature(account)
    }
  });
}

export async function requireLink(context: BankContext, db: Prisma.TransactionClient = prisma, expectedId?: number) {
  const account = await cashAccount(context, db);
  const link = await activeLink(context, account, db);
  if (!link || (expectedId !== undefined && link.id !== expectedId)) {
    throw new OpenFinanceError(
      'Vínculo indisponível ou alterado. Confira os dados da conta e vincule novamente.',
      409
    );
  }
  return { account, link };
}

export async function options(context: BankContext) {
  const client = personalClient(context);
  const account = await cashAccount(context);
  const accounts = await client.listAccounts();
  const linked = await prisma.cashOpenFinanceLink.findMany({
    where: {
      ...ownerWhere(context),
      remoteAccountId: { in: accounts.map((a) => a.id) }
    },
    select: { remoteAccountId: true }
  });
  return {
    accounts: accounts
      .filter((a) => a.type === account.type && a.currency === 'BRL')
      .map((a) => ({
        key: remoteKey(a),
        bankName: a.bankName,
        name: a.name,
        maskedNumber: mask(a.number),
        type: a.type,
        linked: linked.some((l) => l.remoteAccountId === a.id)
      }))
  };
}

export async function linkAccount(context: BankContext, key: string) {
  const client = personalClient(context);
  await cashAccount(context);
  const remote = (await client.listAccounts()).find((a) => remoteKey(a) === key);
  if (!remote) throw new OpenFinanceError('Conta indisponível no Passport. Consulte a lista novamente.');
  const { accountId, userId, companyId } = context;
  return prisma.$transaction(
    async (db) => {
      await lockCashAccount(db, context);
      const local = await cashAccount(context, db);
      const bankCode = remoteBank(remote);
      const localCode = codeOf(local.bankCode) || codeOf(local.bank?.code || null);
      if (
        remote.type !== local.type ||
        remote.currency !== 'BRL' ||
        (localCode && bankCode && localCode !== bankCode) ||
        !numberMatches(local.accountNumber, remote.number)
      ) {
        throw new OpenFinanceError('O banco, número ou tipo da conta diverge do cadastro no Cash.');
      }
      const last = await db.bankStatementImport.findFirst({
        where: { accountId, format: { not: 'API' } },
        select: { bank: true }
      });
      const api = await db.bankStatementImport.findFirst({
        where: { accountId, format: 'API' },
        select: { metadata: true }
      });
      if (api && (api.metadata as Prisma.JsonObject)?.accountKey !== hash(remote.id)) {
        throw new OpenFinanceError(
          'Já há extratos de outra conta do Passport neste cadastro. Confira o vínculo anterior.'
        );
      }
      const numbered = await db.bankStatementImport.findFirst({
        where: { accountId, bankAccount: { not: null } },
        select: { bankAccount: true }
      });
      if (
        (last && last.bank !== bankSource(bankCode)) ||
        !numberMatches(numbered?.bankAccount || null, remote.number)
      ) {
        throw new OpenFinanceError('A conta selecionada diverge dos extratos já importados.');
      }
      return publicLink(
        await db.cashOpenFinanceLink.create({
          data: {
            accountId,
            userId,
            companyId,
            bankCode,
            bankName: remote.bankName,
            itemId: remote.itemId,
            remoteAccountId: remote.id,
            maskedNumber: mask(remote.number),
            accountSignature: signature(local)
          }
        })
      );
    },
    { isolationLevel: 'Serializable' }
  );
}

export async function lockCashAccount(db: Prisma.TransactionClient, context: BankContext) {
  await db.$queryRaw`SELECT id FROM "FinancialAccount" WHERE id=${context.accountId} AND "companyId"=${context.companyId} FOR UPDATE`;
}

export async function unlink(context: BankContext) {
  if (!credentials(context)) throw new OpenFinanceError('Acesso indisponível.', 403);
  await cashAccount(context, prisma, true);
  await prisma.cashOpenFinanceLink.deleteMany({ where: { ...ownerWhere(context), accountId: context.accountId } });
  return { ok: true };
}

export async function checkBalance(context: BankContext) {
  const client = personalClient(context);
  const { link } = await requireLink(context);
  const balance = await client.getBalance(link.remoteAccountId, link.itemId);
  return prisma.$transaction(async (db) => {
    const { account } = await requireLink(context, db, link.id);
    const result = {
      ...balance,
      checkedAt: new Date().toISOString(),
      cashBalance: account.balance.toFixed(2),
      difference: new Prisma.Decimal(balance.amount).minus(account.balance).toFixed(2)
    };
    await db.cashOpenFinanceLink.update({ where: { id: link.id }, data: { lastBalance: result } });
    return result;
  });
}
