import prisma from '../lib/prisma';
import {
  AccountType,
  Prisma,
  RecurringFrequency,
  RecurringTransaction,
  TransactionStatus,
  TransactionType
} from '@prisma/client';
import { parseDecimal } from '../utils/money';
import { logger } from '../utils/logger';
import {
  CreditCardInvoiceReference,
  resolveCreditCardInvoiceReference
} from '../utils/credit-card';


const SUPPORTED_FIXED_TYPES: TransactionType[] = [TransactionType.INCOME, TransactionType.EXPENSE];

export type FixedTemplateWithRelations = RecurringTransaction & {
  fromAccount: {
    id: number;
    name: string;
    type?: string;
    statementClosingDay?: number | null;
    statementDueDay?: number | null;
  } | null;
  toAccount: {
    id: number;
    name: string;
    type?: string;
    statementClosingDay?: number | null;
    statementDueDay?: number | null;
  } | null;
  category: {
    id: number;
    name: string;
    color: string;
  } | null;
};

export type FixedProjectedOccurrence = {
  template: FixedTemplateWithRelations;
  occurrenceDate: Date;
  occurrenceKey: string;
};

export type FixedMaterializationInvoiceReference = CreditCardInvoiceReference & {
  accountId: number;
};

type FixedAccountSelection = {
  id: number;
  type?: string | null;
  statementClosingDay?: number | null;
  statementDueDay?: number | null;
};

type FixedTemplateOccurrenceLike = {
  id?: number;
  type: TransactionType;
  dayOfMonth?: number | null;
  fromAccountId?: number | null;
  toAccountId?: number | null;
  startDate?: Date;
  endDate?: Date | null;
  fromAccount?: {
    id: number;
    type?: string | null;
    statementClosingDay?: number | null;
    statementDueDay?: number | null;
  } | null;
  toAccount?: {
    id: number;
    type?: string | null;
    statementClosingDay?: number | null;
    statementDueDay?: number | null;
  } | null;
};

function startOfDay(date: Date): Date {
  const normalized = new Date(date);
  normalized.setHours(0, 0, 0, 0);
  return normalized;
}

function endOfDay(date: Date): Date {
  const normalized = new Date(date);
  normalized.setHours(23, 59, 59, 999);
  return normalized;
}

function getLastDayOfMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function buildMonthOccurrenceDate(year: number, monthIndex: number, dayOfMonth: number): Date {
  const cappedDay = Math.min(dayOfMonth, getLastDayOfMonth(year, monthIndex));
  return new Date(year, monthIndex, cappedDay);
}

function buildCompetenceKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function buildOccurrenceKeyValue(templateId: number, occurrenceDate: Date): string {
  return `${templateId}:${buildCompetenceKey(occurrenceDate)}`;
}

function ensureTypeAccountConsistency(type: TransactionType, fromAccountId?: number | null, toAccountId?: number | null): void {
  if (!SUPPORTED_FIXED_TYPES.includes(type)) {
    throw new Error('Transacao fixa suporta apenas INCOME ou EXPENSE');
  }

  if (type === TransactionType.INCOME && fromAccountId) {
    throw new Error('Transacao fixa de receita nao pode ter conta de origem');
  }

  if (type === TransactionType.EXPENSE && toAccountId) {
    throw new Error('Transacao fixa de despesa nao pode ter conta de destino');
  }
}

function ensureCreditCardFixedSupport(params: {
  type: TransactionType;
  fromAccountType?: string | null;
  toAccountType?: string | null;
}): void {
  if (
    params.type === TransactionType.INCOME &&
    params.toAccountType === AccountType.CREDIT_CARD
  ) {
    throw new Error('Transacao fixa de receita nao pode usar conta de cartao de credito');
  }
}

function isCreditCardFixedExpenseTemplate(template: Pick<FixedTemplateOccurrenceLike, 'type' | 'fromAccount'>): boolean {
  return (
    template.type === TransactionType.EXPENSE &&
    template.fromAccount?.type === AccountType.CREDIT_CARD
  );
}

function resolveOccurrenceDayOfMonth(
  template: Pick<FixedTemplateOccurrenceLike, 'type' | 'dayOfMonth' | 'fromAccount'>
): number {
  if (isCreditCardFixedExpenseTemplate(template)) {
    const closingDay = template.fromAccount?.statementClosingDay;

    if (!closingDay) {
      throw new Error('Cartao de credito da transacao fixa precisa ter dia de fechamento configurado');
    }

    return closingDay;
  }

  if (!template.dayOfMonth) {
    throw new Error('Dia do vencimento e obrigatorio para transacao fixa fora do cartao');
  }

  return template.dayOfMonth;
}

function buildOccurrenceDateForMonth(
  template: Pick<FixedTemplateOccurrenceLike, 'type' | 'dayOfMonth' | 'fromAccount'>,
  year: number,
  monthIndex: number
): Date {
  return buildMonthOccurrenceDate(year, monthIndex, resolveOccurrenceDayOfMonth(template));
}

function resolveOccurrenceDateForReference(
  template: Pick<FixedTemplateOccurrenceLike, 'type' | 'dayOfMonth' | 'fromAccount'>,
  referenceDate: Date
): Date {
  return buildOccurrenceDateForMonth(template, referenceDate.getFullYear(), referenceDate.getMonth());
}

const materializedOccurrenceInclude = {
  category: { select: { id: true, name: true, color: true } },
  fromAccount: { select: { id: true, name: true, type: true } },
  toAccount: { select: { id: true, name: true, type: true } },
  creditCardInvoice: {
    select: {
      id: true,
      accountId: true,
      referenceYear: true,
      referenceMonth: true,
      dueDate: true,
      status: true,
      settlementType: true
    }
  },
  tags: { select: { id: true, name: true } },
  createdByUser: { select: { id: true, name: true } }
} satisfies Prisma.FinancialTransactionInclude;

async function findMaterializedOccurrence(companyId: number, occurrenceKey: string) {
  return prisma.financialTransaction.findFirst({
    where: {
      companyId,
      occurrenceKey
    },
    include: materializedOccurrenceInclude
  });
}

function creditCardOccurrenceWhere(params: {
  companyId: number;
  templateId: number;
  accountId: number;
  referenceYear: number;
  referenceMonth: number;
}): Prisma.FinancialTransactionWhereInput {
  const monthStart = new Date(
    params.referenceYear,
    params.referenceMonth - 1,
    1,
    0,
    0,
    0,
    0
  );
  const monthEnd = new Date(
    params.referenceYear,
    params.referenceMonth,
    0,
    23,
    59,
    59,
    999
  );

  return {
    companyId: params.companyId,
    recurringTransactionId: params.templateId,
    fromAccountId: params.accountId,
    type: TransactionType.EXPENSE,
    OR: [
      {
        creditCardInvoice: {
          is: {
            accountId: params.accountId,
            referenceYear: params.referenceYear,
            referenceMonth: params.referenceMonth
          }
        }
      },
      { occurrenceKey: null, creditCardInvoiceId: null, date: { gte: monthStart, lte: monthEnd } }
    ]
  };
}

async function findLegacyCreditCardOccurrences(params: Parameters<typeof creditCardOccurrenceWhere>[0]) {
  return prisma.financialTransaction.findMany({
    where: { ...creditCardOccurrenceWhere(params), occurrenceKey: null },
    include: materializedOccurrenceInclude,
    orderBy: { id: 'asc' }
  });
}

function isOccurrenceLinkedToInvoiceReference(
  occurrence: Awaited<ReturnType<typeof findMaterializedOccurrence>>,
  reference: FixedMaterializationInvoiceReference
): boolean {
  return Boolean(
    occurrence?.creditCardInvoice &&
    occurrence.creditCardInvoice.accountId === reference.accountId &&
    occurrence.creditCardInvoice.referenceYear === reference.referenceYear &&
    occurrence.creditCardInvoice.referenceMonth === reference.referenceMonth
  );
}

async function createFixedOccurrence(params: {
  template: RecurringTransaction;
  amount: Prisma.Decimal;
  occurrenceDate: Date;
  occurrenceKey: string;
  fromAccountId: number | null;
  toAccountId: number | null;
  invoice: FixedMaterializationInvoiceReference | null;
  userId: number;
}, tx?: Prisma.TransactionClient) {
  const { template, amount, occurrenceDate, occurrenceKey, invoice } = params;
  const { default: FinancialTransactionService } = await import('./financial-transaction.service');
  const created = await FinancialTransactionService.createTransaction({
    description: template.description,
    amount: amount.toFixed(2),
    date: occurrenceDate,
    dueDate: occurrenceDate,
    effectiveDate: invoice ? occurrenceDate : null,
    type: template.type,
    status: invoice ? TransactionStatus.COMPLETED : TransactionStatus.PENDING,
    notes: template.notes ?? undefined,
    fromAccountId: params.fromAccountId,
    toAccountId: params.toAccountId,
    categoryId: template.categoryId,
    companyId: template.companyId,
    createdBy: params.userId,
    recurringTransactionId: template.id,
    occurrenceKey,
    allowMissingAccount: true,
    creditCardInvoiceReference: invoice ?? undefined
  }, tx, tx ? { deferPostCommitEffects: true } : undefined);
  if (Array.isArray(created)) {
    throw new Error('Materializacao de transacao fixa retornou mais de uma transacao');
  }
  return created;
}

function isMaterializationConcurrencyError(error: any): boolean {
  const message = String(error?.message ?? '');

  return (
    error?.code === 'P2002' ||
    error?.code === 'P2034' ||
    message.includes('Another transaction is using one of these accounts') ||
    message.includes('could not serialize access due to concurrent update') ||
    message.includes('could not obtain lock')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForMaterializedOccurrence(companyId: number, occurrenceKey: string, attempts = 10, delayMs = 50) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const occurrence = await findMaterializedOccurrence(companyId, occurrenceKey);

    if (occurrence) {
      return occurrence;
    }

    if (attempt < attempts - 1) {
      await sleep(delayMs);
    }
  }

  return null;
}

async function resolveFixedAccounts(params: {
  companyId: number;
  fromAccountId?: number | null;
  toAccountId?: number | null;
}): Promise<{
  fromAccount: FixedAccountSelection | null;
  toAccount: FixedAccountSelection | null;
}> {
  const accountIds = [params.fromAccountId, params.toAccountId].filter(
    (accountId): accountId is number => !!accountId
  );

  if (accountIds.length === 0) {
    return {
      fromAccount: null,
      toAccount: null
    };
  }

  const accounts = await prisma.financialAccount.findMany({
    where: {
      companyId: params.companyId,
      id: { in: accountIds }
    },
    select: {
      id: true,
      type: true,
      statementClosingDay: true,
      statementDueDay: true
    }
  });

  const accountById = new Map(accounts.map((account) => [account.id, account]));

  if (params.fromAccountId && !accountById.has(params.fromAccountId)) {
    throw new Error('Conta de origem nao encontrada');
  }

  if (params.toAccountId && !accountById.has(params.toAccountId)) {
    throw new Error('Conta de destino nao encontrada');
  }

  return {
    fromAccount: params.fromAccountId ? accountById.get(params.fromAccountId) ?? null : null,
    toAccount: params.toAccountId ? accountById.get(params.toAccountId) ?? null : null
  };
}

async function ensureCategoryAssignment(params: {
  companyId: number;
  transactionType: TransactionType;
  categoryId?: number | null;
}): Promise<void> {
  if (!params.categoryId) {
    return;
  }

  const category = await prisma.financialCategory.findFirst({
    where: {
      id: params.categoryId,
      companyId: params.companyId
    },
    select: {
      id: true,
      type: true
    }
  });

  if (!category) {
    throw new Error('Categoria financeira nao encontrada para a empresa');
  }

  if (category.type !== params.transactionType) {
    throw new Error('Categoria financeira incompativel com o tipo da transacao fixa');
  }

}

function ensureFixedScheduleConfiguration(params: {
  type: TransactionType;
  dayOfMonth?: number | null;
  fromAccount: FixedAccountSelection | null;
  toAccount: FixedAccountSelection | null;
}): void {
  ensureCreditCardFixedSupport({
    type: params.type,
    fromAccountType: params.fromAccount?.type ?? null,
    toAccountType: params.toAccount?.type ?? null
  });

  if (params.type === TransactionType.EXPENSE && params.fromAccount?.type === AccountType.CREDIT_CARD) {
    if (!params.fromAccount.statementClosingDay || !params.fromAccount.statementDueDay) {
      throw new Error('Cartao de credito da transacao fixa precisa ter fechamento e vencimento configurados');
    }

    return;
  }

  if (!params.dayOfMonth || params.dayOfMonth < 1 || params.dayOfMonth > 31) {
    throw new Error('Dia do vencimento e obrigatorio para transacao fixa fora do cartao');
  }
}

function computeNextDueDate(
  baseDate: Date,
  template: Pick<FixedTemplateOccurrenceLike, 'type' | 'dayOfMonth' | 'fromAccount'>
): Date {
  const normalizedBase = startOfDay(baseDate);
  const sameMonthCandidate = resolveOccurrenceDateForReference(template, normalizedBase);

  if (sameMonthCandidate >= normalizedBase) {
    return sameMonthCandidate;
  }

  const nextMonth = new Date(normalizedBase.getFullYear(), normalizedBase.getMonth() + 1, 1);
  return buildOccurrenceDateForMonth(template, nextMonth.getFullYear(), nextMonth.getMonth());
}

function computeTemplateNextDueDate(params: {
  startDate: Date;
  type: TransactionType;
  dayOfMonth?: number | null;
  fromAccount: FixedAccountSelection | null;
}): Date {
  const today = startOfDay(new Date());
  const referenceDate = params.startDate > today ? params.startDate : today;

  return computeNextDueDate(referenceDate, {
    type: params.type,
    dayOfMonth: params.dayOfMonth,
    fromAccount: params.fromAccount
  });
}

async function resolveMaterializationAccountIds(params: {
  companyId: number;
  type: TransactionType;
  fromAccountId?: number | null;
  toAccountId?: number | null;
}): Promise<{ fromAccountId: number | null; toAccountId: number | null }> {
  const fromAccountId = params.fromAccountId ?? null;
  const toAccountId = params.toAccountId ?? null;

  if (
    (params.type === TransactionType.EXPENSE && fromAccountId) ||
    (params.type === TransactionType.INCOME && toAccountId)
  ) {
    return { fromAccountId, toAccountId };
  }

  const defaultAccount = await prisma.financialAccount.findFirst({
    where: {
      companyId: params.companyId,
      isDefault: true,
      isActive: true,
      type: { not: AccountType.CREDIT_CARD }
    },
    select: { id: true }
  });

  if (!defaultAccount) {
    return { fromAccountId, toAccountId };
  }

  if (params.type === TransactionType.EXPENSE) {
    return {
      fromAccountId: fromAccountId ?? defaultAccount.id,
      toAccountId
    };
  }

  if (params.type === TransactionType.INCOME) {
    return {
      fromAccountId,
      toAccountId: toAccountId ?? defaultAccount.id
    };
  }

  return { fromAccountId, toAccountId };
}

export default class FixedTransactionService {
  static getProjectionCutoffDate(referenceDate: Date = new Date(), includeToday = false): Date {
    const cutoff = startOfDay(referenceDate);

    if (!includeToday) {
      cutoff.setDate(cutoff.getDate() + 1);
    }

    return cutoff;
  }

  static ensureManualProjectionOccurrenceAllowed(
    occurrenceDate: Date,
    referenceDate: Date = new Date()
  ): void {
    const normalizedOccurrenceDate = startOfDay(occurrenceDate);
    const cutoffDate = this.getProjectionCutoffDate(referenceDate);

    if (normalizedOccurrenceDate < cutoffDate) {
      throw new Error(
        'Nao e possivel materializar ou ignorar manualmente ocorrencias projetadas no passado ou no dia atual'
      );
    }
  }

  static async createFixedTransaction(data: {
    description: string;
    amount: number | string;
    type: TransactionType;
    dayOfMonth?: number | null;
    startDate?: Date;
    endDate?: Date | null;
    notes?: string;
    fromAccountId?: number | null;
    toAccountId?: number | null;
    categoryId?: number | null;
    companyId: number;
    createdBy: number;
  }): Promise<FixedTemplateWithRelations> {
    const startDate = startOfDay(data.startDate ?? new Date());
    const endDate = data.endDate ? endOfDay(data.endDate) : null;

    if (endDate && endDate < startDate) {
      throw new Error('Data final deve ser posterior ou igual a data inicial');
    }

    ensureTypeAccountConsistency(data.type, data.fromAccountId, data.toAccountId);
    const accounts = await resolveFixedAccounts({
      companyId: data.companyId,
      fromAccountId: data.fromAccountId,
      toAccountId: data.toAccountId
    });

    ensureFixedScheduleConfiguration({
      type: data.type,
      dayOfMonth: data.dayOfMonth,
      ...accounts
    });
    await ensureCategoryAssignment({
      companyId: data.companyId,
      transactionType: data.type,
      categoryId: data.categoryId
    });

    const resolvedDayOfMonth =
      data.type === TransactionType.EXPENSE && accounts.fromAccount?.type === AccountType.CREDIT_CARD
        ? null
        : data.dayOfMonth ?? null;

    const created = await prisma.recurringTransaction.create({
      data: {
        description: data.description,
        amount: parseDecimal(data.amount),
        type: data.type,
        frequency: RecurringFrequency.MONTHLY,
        dayOfMonth: resolvedDayOfMonth,
        dayOfWeek: null,
        startDate,
        endDate,
        nextDueDate: computeTemplateNextDueDate({
          startDate,
          type: data.type,
          dayOfMonth: resolvedDayOfMonth,
          fromAccount: accounts.fromAccount
        }),
        isActive: true,
        notes: data.notes,
        fromAccountId: data.fromAccountId ?? null,
        toAccountId: data.toAccountId ?? null,
        categoryId: data.categoryId ?? null,
        companyId: data.companyId,
        createdBy: data.createdBy
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      }
    });

    logger.info('Fixed transaction template created', {
      templateId: created.id,
      companyId: data.companyId,
      type: data.type
    });

    return created;
  }

  static async listFixedTransactions(params: {
    companyId: number;
    includeInactive?: boolean;
    type?: TransactionType;
  }): Promise<FixedTemplateWithRelations[]> {
    const { companyId, includeInactive = false, type } = params;

    return prisma.recurringTransaction.findMany({
      where: {
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: type ?? { in: SUPPORTED_FIXED_TYPES },
        ...(includeInactive ? {} : { isActive: true })
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }]
    });
  }

  static async getFixedTransactionById(id: number, companyId: number): Promise<FixedTemplateWithRelations | null> {
    return prisma.recurringTransaction.findFirst({
      where: {
        id,
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES }
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      }
    });
  }

  static async updateFixedTransaction(
    id: number,
    data: Partial<{
      description: string;
      amount: number | string;
      type: TransactionType;
      dayOfMonth: number | null;
      notes?: string;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
      endDate?: Date | null;
      isActive?: boolean;
    }>,
    companyId: number
  ): Promise<FixedTemplateWithRelations> {
    const existing = await prisma.recurringTransaction.findFirst({
      where: {
        id,
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES }
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        }
      }
    });

    if (!existing) {
      throw new Error('Transacao fixa nao encontrada');
    }

    const nextType = (data.type ?? existing.type) as TransactionType;
    const nextFromAccountId = data.fromAccountId !== undefined ? data.fromAccountId : existing.fromAccountId;
    const nextToAccountId = data.toAccountId !== undefined ? data.toAccountId : existing.toAccountId;
    const nextAccounts = await resolveFixedAccounts({
      companyId,
      fromAccountId: nextFromAccountId,
      toAccountId: nextToAccountId
    });
    const nextDayOfMonth =
      data.dayOfMonth !== undefined ? data.dayOfMonth : existing.dayOfMonth;

    ensureTypeAccountConsistency(nextType, nextFromAccountId, nextToAccountId);
    ensureFixedScheduleConfiguration({
      type: nextType,
      dayOfMonth: nextDayOfMonth,
      ...nextAccounts
    });
    await ensureCategoryAssignment({
      companyId,
      transactionType: nextType,
      categoryId: data.categoryId !== undefined ? data.categoryId : existing.categoryId
    });

    const resolvedDayOfMonth =
      nextType === TransactionType.EXPENSE && nextAccounts.fromAccount?.type === AccountType.CREDIT_CARD
        ? null
        : nextDayOfMonth ?? null;

    const requestedEndDate = data.endDate !== undefined
      ? (data.endDate ? endOfDay(data.endDate) : null)
      : existing.endDate;

    if (requestedEndDate && requestedEndDate < existing.startDate) {
      throw new Error('Data final deve ser posterior ou igual a data inicial da fixa');
    }

    const updated = await prisma.recurringTransaction.update({
      where: { id: existing.id },
      data: {
        description: data.description ?? existing.description,
        amount: data.amount !== undefined ? parseDecimal(data.amount) : existing.amount,
        type: nextType,
        frequency: RecurringFrequency.MONTHLY,
        dayOfMonth: resolvedDayOfMonth,
        dayOfWeek: null,
        startDate: existing.startDate,
        endDate: requestedEndDate,
        nextDueDate: computeTemplateNextDueDate({
          startDate: existing.startDate,
          type: nextType,
          dayOfMonth: resolvedDayOfMonth,
          fromAccount: nextAccounts.fromAccount
        }),
        isActive: data.isActive ?? existing.isActive,
        notes: data.notes !== undefined ? data.notes : existing.notes,
        fromAccountId: nextFromAccountId ?? null,
        toAccountId: nextToAccountId ?? null,
        categoryId: data.categoryId !== undefined ? data.categoryId : existing.categoryId
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      }
    });

    logger.info('Fixed transaction updated', {
      templateId: existing.id,
      companyId
    });

    return updated;
  }

  static async cancelFixedTransaction(id: number, companyId: number): Promise<FixedTemplateWithRelations> {
    const existing = await prisma.recurringTransaction.findFirst({
      where: {
        id,
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES }
      }
    });

    if (!existing) {
      throw new Error('Transacao fixa nao encontrada');
    }

    const today = endOfDay(new Date());

    return prisma.recurringTransaction.update({
      where: { id },
      data: {
        isActive: false,
        endDate: existing.endDate && existing.endDate < today ? existing.endDate : today
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      }
    });
  }

  static async getMaterializedTransactionCounts(
    templateIds: number[],
    companyId: number
  ): Promise<Map<number, number>> {
    if (templateIds.length === 0) {
      return new Map();
    }

    const counts = await prisma.financialTransaction.groupBy({
      by: ['recurringTransactionId'],
      where: {
        companyId,
        recurringTransactionId: { in: templateIds }
      },
      _count: {
        recurringTransactionId: true
      }
    });

    return new Map(
      counts
        .filter((item) => item.recurringTransactionId !== null)
        .map((item) => [item.recurringTransactionId as number, item._count.recurringTransactionId])
    );
  }

  static async deleteFixedTransaction(id: number, companyId: number): Promise<void> {
    const existing = await prisma.recurringTransaction.findFirst({
      where: {
        id,
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES }
      }
    });

    if (!existing) {
      throw new Error('Transacao fixa nao encontrada');
    }

    const materializedCount = await prisma.financialTransaction.count({
      where: {
        companyId,
        recurringTransactionId: id
      }
    });

    if (materializedCount > 0) {
      throw new Error('Nao e possivel excluir transacao fixa com ocorrencias materializadas');
    }

    await prisma.recurringTransaction.delete({
      where: { id }
    });
  }

  static async getTemplatesForProjection(params: {
    companyId: number;
    rangeStart: Date;
    rangeEnd: Date;
    accessibleAccountIds?: number[];
  }, existingTx?: Prisma.TransactionClient): Promise<FixedTemplateWithRelations[]> {
    const { companyId, rangeStart, rangeEnd, accessibleAccountIds } = params;

    const accountRestriction = accessibleAccountIds && accessibleAccountIds.length > 0
      ? {
          OR: [
            { fromAccountId: null, toAccountId: null },
            { type: TransactionType.INCOME, toAccountId: { in: accessibleAccountIds } },
            { type: TransactionType.EXPENSE, fromAccountId: { in: accessibleAccountIds } }
          ]
        }
      : accessibleAccountIds
        ? {
            OR: [{ fromAccountId: null, toAccountId: null }]
          }
      : {};

    return (existingTx ?? prisma).recurringTransaction.findMany({
      where: {
        companyId,
        isActive: true,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES },
        startDate: { lte: rangeEnd },
        OR: [
          { endDate: null },
          { endDate: { gte: rangeStart } }
        ],
        ...accountRestriction
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      }
    });
  }

  static async listMissingProjectedOccurrences(params: {
    companyId: number;
    rangeStart: Date;
    rangeEnd: Date;
    accessibleAccountIds?: number[];
    templateFilter?: (template: FixedTemplateWithRelations) => boolean;
    occurrenceFilter?: (occurrence: FixedProjectedOccurrence) => boolean;
  }): Promise<FixedProjectedOccurrence[]> {
    const {
      companyId,
      rangeStart,
      rangeEnd,
      accessibleAccountIds,
      templateFilter,
      occurrenceFilter
    } = params;

    if (rangeEnd < rangeStart) {
      return [];
    }

    const templates = await this.getTemplatesForProjection({
      companyId,
      rangeStart,
      rangeEnd,
      accessibleAccountIds
    });

    if (templates.length === 0) {
      return [];
    }

    const startCursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1, 12, 0, 0, 0);
    const endCursor = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1, 12, 0, 0, 0);
    const projectedOccurrences: FixedProjectedOccurrence[] = [];

    for (const template of templates) {
      if (templateFilter && !templateFilter(template)) {
        continue;
      }

      let cursor = new Date(startCursor);

      while (cursor <= endCursor) {
        const occurrenceDate = this.buildVirtualDateForMonth(
          template,
          cursor.getFullYear(),
          cursor.getMonth()
        );

        if (template.startDate <= occurrenceDate && (!template.endDate || template.endDate >= occurrenceDate)) {
          const occurrence = {
            template,
            occurrenceDate,
            occurrenceKey: buildOccurrenceKeyValue(template.id, occurrenceDate)
          };

          if (!occurrenceFilter || occurrenceFilter(occurrence)) {
            projectedOccurrences.push(occurrence);
          }
        }

        cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1, 12, 0, 0, 0);
      }
    }

    if (projectedOccurrences.length === 0) {
      return [];
    }

    const existingOccurrences = await prisma.financialTransaction.findMany({
      where: {
        companyId,
        occurrenceKey: {
          in: Array.from(new Set(projectedOccurrences.map((occurrence) => occurrence.occurrenceKey)))
        }
      },
      select: {
        occurrenceKey: true
      }
    });

    const existingOccurrenceKeys = new Set(
      existingOccurrences
        .map((transaction) => transaction.occurrenceKey)
        .filter((occurrenceKey): occurrenceKey is string => Boolean(occurrenceKey))
    );

    return projectedOccurrences.filter(
      (occurrence) => !existingOccurrenceKeys.has(occurrence.occurrenceKey)
    );
  }

  /** Validate the chosen monthly occurrence and only write it when applying the statement amount. */
  static async reconcileCardOccurrenceTx(tx: Prisma.TransactionClient, params: {
    templateId: number;
    occurrenceKey: string;
    invoiceReference: FixedMaterializationInvoiceReference;
    companyId: number;
    userId: number;
    amount: string;
    expectedTransactionId?: number;
    keepCashAmount?: string;
  }): Promise<{ transactionId: number; created: boolean; amountChanged: boolean }> {
    const { templateId, companyId, invoiceReference, occurrenceKey, expectedTransactionId } = params;
    const { accountId, referenceYear, referenceMonth } = invoiceReference;
    const amount = new Prisma.Decimal(params.amount);
    if (params.keepCashAmount !== undefined && !expectedTransactionId) {
      throw new Error('Para manter o valor, escolha uma ocorrência já lançada.');
    }
    if (!amount.isFinite() || !amount.gt(0) || amount.decimalPlaces() > 2) {
      throw new Error('Valor do extrato inválido para a ocorrência da fixa.');
    }

    // The closing job, invoice payments and other financial writers all serialize on the card.
    // Lock before deciding whether this occurrence already has a transaction.
    const accounts = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT id FROM "FinancialAccount" WHERE id = ${accountId} AND "companyId" = ${companyId}
        AND type = 'CREDIT_CARD' AND "isActive" FOR NO KEY UPDATE
    `;
    if (!accounts.length) {
      throw new Error('Cartão indisponível para conciliar a fixa.');
    }
    const savedInvoice = await tx.creditCardInvoice.findUnique({
      where: { unique_credit_card_invoice_reference: { accountId, referenceYear, referenceMonth } },
      select: {
        closingDate: true, dueDate: true, status: true, settlementType: true,
        paymentTransaction: { select: { status: true } }
      }
    });
    if (savedInvoice?.status === 'PAID' || savedInvoice?.settlementType || savedInvoice?.paymentTransaction?.status === 'COMPLETED') {
      throw new Error('A fatura já está paga.');
    }
    const invoice = savedInvoice
      ? { ...invoiceReference, closingDate: savedInvoice.closingDate, dueDate: savedInvoice.dueDate }
      : invoiceReference;
    const occurrenceDate = startOfDay(invoice.closingDate);
    if (
      referenceMonth !== occurrenceDate.getMonth() + 1 || referenceYear !== occurrenceDate.getFullYear() ||
      buildOccurrenceKeyValue(templateId, occurrenceDate) !== occurrenceKey
    ) {
      throw new Error('A ocorrência da fixa não pertence à fatura selecionada.');
    }

    const [template] = await tx.$queryRaw<RecurringTransaction[]>`
      SELECT * FROM "RecurringTransaction"
      WHERE id = ${templateId} AND "companyId" = ${companyId} AND "fromAccountId" = ${accountId}
        AND type = 'EXPENSE' AND frequency = 'MONTHLY'
      FOR SHARE
    `;
    if (!template) {
      throw new Error('Fixa mensal não encontrada neste cartão.');
    }

    const occurrences = await tx.financialTransaction.findMany({
      where: { companyId, OR: [
        { occurrenceKey },
        creditCardOccurrenceWhere({ companyId, templateId, accountId, referenceYear, referenceMonth })
      ] },
      select: { id: true },
      take: 2
    });
    if (occurrences.length > 1) {
      throw new Error('Há mais de uma ocorrência desta fixa na fatura.');
    }
    const [candidate] = occurrences;
    if (expectedTransactionId !== undefined && candidate?.id !== expectedTransactionId) {
      throw new Error('O lançamento da fixa selecionado mudou. Atualize a conciliação.');
    }
    if (candidate) {
      await tx.$queryRaw`SELECT id FROM "FinancialTransaction" WHERE id = ${candidate.id} AND "companyId" = ${companyId} FOR UPDATE`;
      const existing = await tx.financialTransaction.findUniqueOrThrow({
        where: { id: candidate.id, companyId },
        include: { creditCardInvoice: { select: { accountId: true, referenceYear: true, referenceMonth: true } } }
      });
      const originInvoice = existing.creditCardInvoice;
      if (
        existing.fromAccountId !== accountId || existing.recurringTransactionId !== template.id ||
        existing.type !== TransactionType.EXPENSE || originInvoice?.accountId !== accountId ||
        originInvoice.referenceYear !== referenceYear || originInvoice.referenceMonth !== referenceMonth ||
        (existing.occurrenceKey !== null && existing.occurrenceKey !== occurrenceKey) ||
        existing.archivedAt || existing.status === TransactionStatus.CANCELED ||
        existing.isExternalCreditCardSettlement ||
        (existing.installmentNumber ?? 1) !== 1 || (existing.totalInstallments ?? 1) !== 1
      ) {
        throw new Error('O lançamento não é uma ocorrência disponível desta fixa na fatura.');
      }
      if (params.keepCashAmount !== undefined) {
        // This is an assertion about the amount the user saw, never an amount to write.
        if (!existing.amount.equals(params.keepCashAmount)) {
          throw new Error('O valor da fixa mudou no Cash. Atualize a conciliação e confira o lançamento.');
        }
        return { transactionId: existing.id, created: false, amountChanged: false };
      }
      const amountChanged = !existing.amount.equals(amount);
      if (amountChanged) {
        const { default: FinancialTransactionService } = await import('./financial-transaction.service');
        await FinancialTransactionService.adjustReconciledFixedAmountTx(tx, existing, amount, companyId);
      }
      if (existing.occurrenceKey === null) {
        await tx.financialTransaction.update({ where: { id: existing.id }, data: { occurrenceKey } });
      }
      return { transactionId: existing.id, created: false, amountChanged };
    }

    if (!template.isActive || template.startDate > occurrenceDate || (template.endDate && template.endDate < occurrenceDate)) {
      throw new Error('A fixa não está vigente nesta fatura.');
    }
    const created = await createFixedOccurrence({
      template, amount, occurrenceDate, occurrenceKey, invoice, userId: params.userId,
      fromAccountId: accountId, toAccountId: template.toAccountId
    }, tx);
    return { transactionId: created.id, created: true, amountChanged: false };
  }

  static async materializeOccurrence(params: {
    templateId: number;
    occurrenceDate: Date;
    companyId: number;
    userId: number;
    enforceProjectionCutoff?: boolean;
    referenceDate?: Date;
    creditCardInvoiceReference?: FixedMaterializationInvoiceReference;
    allowInactiveTemplate?: boolean;
  }): Promise<{ transaction: any; created: boolean }> {
    const { templateId, companyId, userId } = params;
    const requestedOccurrenceDate = startOfDay(params.occurrenceDate);

    const template = await prisma.recurringTransaction.findFirst({
      where: {
        id: templateId,
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES }
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        toAccount: {
          select: {
            id: true,
            name: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: { select: { id: true, name: true, color: true } }
      }
    });

    if (!template) {
      throw new Error('Template de transacao fixa nao encontrado');
    }

    const isCreditCardFixedExpense = isCreditCardFixedExpenseTemplate(template);
    const explicitInvoiceReference = params.creditCardInvoiceReference;

    if (explicitInvoiceReference && !isCreditCardFixedExpense) {
      throw new Error('Referencia de fatura so pode ser usada em fixa de cartao de credito');
    }

    if (
      explicitInvoiceReference &&
      explicitInvoiceReference.accountId !== template.fromAccountId
    ) {
      throw new Error('Referencia de fatura nao pertence ao cartao da transacao fixa');
    }

    const occurrenceDate = explicitInvoiceReference
      ? startOfDay(explicitInvoiceReference.closingDate)
      : resolveOccurrenceDateForReference(template, requestedOccurrenceDate);

    if (params.enforceProjectionCutoff) {
      this.ensureManualProjectionOccurrenceAllowed(
        occurrenceDate,
        params.referenceDate
      );
    }

    if (!template.isActive && !params.allowInactiveTemplate) {
      throw new Error('Template de transacao fixa inativo');
    }

    if (template.startDate > occurrenceDate) {
      throw new Error('Ocorrencia anterior ao inicio do template');
    }

    if (template.endDate && template.endDate < occurrenceDate) {
      throw new Error('Ocorrencia posterior ao fim do template');
    }

    if (!explicitInvoiceReference) {
      ensureFixedScheduleConfiguration({
        type: template.type,
        dayOfMonth: template.dayOfMonth,
        fromAccount: template.fromAccount
          ? {
              id: template.fromAccount.id,
              type: template.fromAccount.type ?? undefined,
              statementClosingDay: template.fromAccount.statementClosingDay,
              statementDueDay: template.fromAccount.statementDueDay
            }
          : null,
        toAccount: template.toAccount
          ? {
              id: template.toAccount.id,
              type: template.toAccount.type ?? undefined,
              statementClosingDay: template.toAccount.statementClosingDay,
              statementDueDay: template.toAccount.statementDueDay
            }
          : null
      });
    }

    const occurrenceKey = buildOccurrenceKeyValue(template.id, occurrenceDate);
    const targetInvoiceReference: FixedMaterializationInvoiceReference | null =
      isCreditCardFixedExpense
        ? {
            ...(explicitInvoiceReference ?? resolveCreditCardInvoiceReference(
              occurrenceDate,
              template.fromAccount?.statementClosingDay as number,
              template.fromAccount?.statementDueDay as number
            )),
            accountId: template.fromAccountId as number
          }
        : null;

    const existing = await findMaterializedOccurrence(companyId, occurrenceKey);

    if (existing) {
      if (
        targetInvoiceReference &&
        !isOccurrenceLinkedToInvoiceReference(existing, targetInvoiceReference)
      ) {
        logger.warn('Fixed occurrence key exists outside the expected invoice', {
          companyId,
          templateId: template.id,
          occurrenceKey,
          transactionId: existing.id,
          expectedAccountId: targetInvoiceReference.accountId,
          expectedReferenceYear: targetInvoiceReference.referenceYear,
          expectedReferenceMonth: targetInvoiceReference.referenceMonth,
          actualInvoice: existing.creditCardInvoice
        });
      }

      return { transaction: existing, created: false };
    }

    if (targetInvoiceReference) {
      const legacyOccurrences = await findLegacyCreditCardOccurrences({
        companyId,
        templateId: template.id,
        accountId: targetInvoiceReference.accountId,
        referenceYear: targetInvoiceReference.referenceYear,
        referenceMonth: targetInvoiceReference.referenceMonth
      });

      if (legacyOccurrences.length > 1) {
        logger.warn('Ambiguous legacy fixed transaction occurrences found', {
          companyId,
          templateId: template.id,
          accountId: targetInvoiceReference.accountId,
          referenceYear: targetInvoiceReference.referenceYear,
          referenceMonth: targetInvoiceReference.referenceMonth,
          transactionIds: legacyOccurrences.map((occurrence) => occurrence.id)
        });
      }

      if (legacyOccurrences.length >= 1) {
        return { transaction: legacyOccurrences[0], created: false };
      }
    }

    try {
      const resolvedAccounts = await resolveMaterializationAccountIds({
        companyId,
        type: template.type,
        fromAccountId: template.fromAccountId,
        toAccountId: template.toAccountId
      });

      const createdResult = await createFixedOccurrence({
        template, amount: template.amount, occurrenceDate, occurrenceKey, userId,
        invoice: targetInvoiceReference, ...resolvedAccounts
      });

      const created = await findMaterializedOccurrence(companyId, occurrenceKey);

      if (!created) {
        throw new Error('Nao foi possivel localizar a ocorrencia materializada');
      }

      logger.info('Fixed transaction occurrence materialized', {
        templateId,
        occurrenceKey,
        companyId,
        transactionId: created.id,
        materializedTransactionId: createdResult.id
      });

      return { transaction: created, created: true };
    } catch (error: any) {
      if (isMaterializationConcurrencyError(error)) {
        const duplicated = await waitForMaterializedOccurrence(companyId, occurrenceKey);

        if (duplicated) {
          if (
            targetInvoiceReference &&
            !isOccurrenceLinkedToInvoiceReference(duplicated, targetInvoiceReference)
          ) {
            logger.warn('Concurrent fixed occurrence key was created outside the expected invoice', {
              companyId,
              templateId: template.id,
              occurrenceKey,
              transactionId: duplicated.id,
              expectedAccountId: targetInvoiceReference.accountId,
              expectedReferenceYear: targetInvoiceReference.referenceYear,
              expectedReferenceMonth: targetInvoiceReference.referenceMonth,
              actualInvoice: duplicated.creditCardInvoice
            });
          }

          return { transaction: duplicated, created: false };
        }
      }

      throw error;
    }
  }

  static async materializeDueOccurrencesForDate(referenceDate: Date = new Date()): Promise<{
    processed: number;
    created: number;
    failed: number;
    errors: Array<{ templateId: number; companyId: number; error: string }>;
  }> {
    const today = startOfDay(referenceDate);

    const templates = await prisma.recurringTransaction.findMany({
      where: {
        isActive: true,
        frequency: RecurringFrequency.MONTHLY,
        type: { in: SUPPORTED_FIXED_TYPES },
        startDate: { lte: today },
        OR: [
          { endDate: null },
          { endDate: { gte: today } }
        ]
      },
      select: {
        id: true,
        companyId: true,
        createdBy: true,
        type: true,
        dayOfMonth: true,
        fromAccount: {
          select: {
            id: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        }
      }
    });

    let createdCount = 0;
    let failedCount = 0;
    const errors: Array<{ templateId: number; companyId: number; error: string }> = [];

    for (const template of templates) {
      try {
        const expectedDate = resolveOccurrenceDateForReference(template, today);

        if (expectedDate.getTime() > today.getTime()) {
          continue;
        }

        const result = await this.materializeOccurrence({
          templateId: template.id,
          companyId: template.companyId,
          occurrenceDate: today,
          userId: template.createdBy
        });

        if (result.created) {
          createdCount += 1;
        }
      } catch (error: any) {
        failedCount += 1;
        errors.push({
          templateId: template.id,
          companyId: template.companyId,
          error: error?.message ?? String(error)
        });
        logger.warn('Skipping fixed transaction template during daily materialization', {
          templateId: template.id,
          companyId: template.companyId,
          referenceDate: today.toISOString(),
          error: error?.message ?? String(error)
        });
      }
    }

    return {
      processed: templates.length,
      created: createdCount,
      failed: failedCount,
      errors: errors.slice(0, 20)
    };
  }

  static isCreditCardFixedExpenseTemplate(template: Pick<FixedTemplateOccurrenceLike, 'type' | 'fromAccount'>): boolean {
    return isCreditCardFixedExpenseTemplate(template);
  }

  static buildVirtualDateForMonth(
    template: Pick<FixedTemplateOccurrenceLike, 'type' | 'dayOfMonth' | 'fromAccount'>,
    year: number,
    monthIndex: number
  ): Date {
    return buildOccurrenceDateForMonth(template, year, monthIndex);
  }

  static resolveOccurrenceDateForReference(
    template: Pick<FixedTemplateOccurrenceLike, 'type' | 'dayOfMonth' | 'fromAccount'>,
    referenceDate: Date
  ): Date {
    return resolveOccurrenceDateForReference(template, referenceDate);
  }

  static buildOccurrenceKey(templateId: number, occurrenceDate: Date): string {
    return buildOccurrenceKeyValue(templateId, occurrenceDate);
  }
}
