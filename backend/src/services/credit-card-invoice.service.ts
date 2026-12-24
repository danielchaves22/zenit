import prisma from '../lib/prisma';
import {
  AccountType,
  CreditCardCreditKind,
  CreditCardInvoiceStatus,
  Prisma,
  RecurringFrequency,
  TransactionStatus,
  TransactionType
} from '@prisma/client';
import { CreditCardInvoiceSettlementType } from '@prisma/client';
import FinancialTransactionService from './financial-transaction.service';
import FixedTransactionService, {
  buildOccurrenceKeyValue,
  FixedMaterializationInvoiceReference
} from './fixed-transaction.service';
import {
  buildCreditCardInvoiceReferenceForMonth,
  getDerivedInvoiceStatus,
  resolveCreditCardInvoiceReference,
  resolveCreditCardInvoiceStatus
} from '../utils/credit-card';
import { getBankIconPath } from '../catalogs/bank-catalog';
import {
  calculateCreditCardInvoiceTotals,
  calculateCreditCardInvoiceTotalsByIds
} from '../utils/credit-card-invoice-totals';

const CREDIT_CARD_RECONCILIATION_MUTATION_TTL_MS = 10 * 60 * 1000;

function formatInvoiceLabel(referenceMonth: number, referenceYear: number) {
  return `${String(referenceMonth).padStart(2, '0')}/${referenceYear}`;
}

function normalizeMoney(value: Prisma.Decimal | number | string | null | undefined): number {
  if (value === null || value === undefined) {
    return 0;
  }

  return Number(value);
}

function toDecimal(value: Prisma.Decimal | number | string | null | undefined): Prisma.Decimal {
  if (value === null || value === undefined) {
    return new Prisma.Decimal(0);
  }

  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
}

type CompletedInvoicePayment = {
  transactionId: number;
  paymentDate: Date;
};

function resolveInvoiceSettlementState(params: {
  closingDate: Date;
  dueDate: Date;
  existingSettledAt?: Date | null;
  outstandingAmount: Prisma.Decimal;
  externalSettlementCount: number;
  completedPayments: CompletedInvoicePayment[];
}) {
  const latestPayment = [...params.completedPayments]
    .sort((left, right) => right.paymentDate.getTime() - left.paymentDate.getTime())[0] ?? null;
  const lifecycleStatus = resolveCreditCardInvoiceStatus(params.closingDate, false);
  const hasTransferPayments = params.completedPayments.length > 0;
  const hasExternalSettlements = params.externalSettlementCount > 0;
  const isSettled =
    lifecycleStatus === CreditCardInvoiceStatus.CLOSED &&
    params.outstandingAmount.lte(0) &&
    (hasTransferPayments || hasExternalSettlements);

  return {
    paymentTransactionId: latestPayment?.transactionId ?? null,
    status: isSettled ? CreditCardInvoiceStatus.PAID : lifecycleStatus,
    settlementType: isSettled
      ? hasTransferPayments
        ? CreditCardInvoiceSettlementType.TRANSFER
        : CreditCardInvoiceSettlementType.EXTERNAL
      : null,
    settledAt: isSettled
      ? latestPayment?.paymentDate || params.existingSettledAt || params.dueDate
      : null
  };
}

function sameNullableDate(left: Date | null | undefined, right: Date | null | undefined) {
  return (left?.getTime() ?? null) === (right?.getTime() ?? null);
}

function buildProjectionKey(referenceYear: number, referenceMonth: number) {
  return `${referenceYear}-${String(referenceMonth).padStart(2, '0')}`;
}

function parseProjectionKey(projectionKey: string) {
  const match = projectionKey.match(/^(\d{4})-(\d{2})$/);

  if (!match) {
    throw new Error('Chave de projeção de fatura inválida');
  }

  const referenceYear = Number(match[1]);
  const referenceMonth = Number(match[2]);

  if (referenceMonth < 1 || referenceMonth > 12) {
    throw new Error('Chave de projeção de fatura inválida');
  }

  return { referenceYear, referenceMonth };
}

function buildProjectionWindow(now: Date = new Date()) {
  return Array.from({ length: 10 }, (_, index) => {
    const referenceBase = new Date(now.getFullYear(), now.getMonth() + index, 1, 12, 0, 0, 0);

    return {
      referenceYear: referenceBase.getFullYear(),
      referenceMonth: referenceBase.getMonth() + 1,
      projectionKey: buildProjectionKey(referenceBase.getFullYear(), referenceBase.getMonth() + 1)
    };
  });
}

function isProjectionInWindow(referenceYear: number, referenceMonth: number, now: Date = new Date()) {
  return buildProjectionWindow(now).some(
    (entry) => entry.referenceYear === referenceYear && entry.referenceMonth === referenceMonth
  );
}

type CardAccountWithConfig = {
  id: number;
  name: string;
  type: string;
  balance: Prisma.Decimal;
  bankName: string | null;
  bankCode: string | null;
  bankId: number | null;
  accountNumber: string | null;
  creditLimit: Prisma.Decimal | null;
  cardColor: string | null;
  isActive: boolean;
  statementClosingDay: number | null;
  statementDueDay: number | null;
};

type ProjectedFixedInvoiceTransaction = {
  id: null;
  description: string;
  amount: string;
  installmentNumber: null;
  totalInstallments: null;
  dueDate: string;
  date: string;
  effectiveDate: null;
  isExternalCreditCardSettlement: false;
  isProjected: true;
  isFixedProjection: true;
  fixedTemplateId: number;
  occurrenceKey: string;
  category: {
    id: number;
    name: string;
    color: string;
  } | null;
};

type InvoiceProjectionBucket = {
  referenceYear: number;
  referenceMonth: number;
  projectionKey: string;
  closingDate: Date;
  dueDate: Date;
  projectedTransactions: ProjectedFixedInvoiceTransaction[];
};

type FixedMaterializationReason =
  | 'READY'
  | 'INVOICE_OPEN'
  | 'INVOICE_PAID'
  | 'ACCOUNT_INACTIVE'
  | 'NOTHING_TO_MATERIALIZE';

type FixedMaterializationMissingOccurrence = {
  templateId: number;
  description: string;
  amount: string;
  occurrenceKey: string;
  occurrenceDate: Date;
  templateIsActive: boolean;
};

type FixedMaterializationMaterializedOccurrence = FixedMaterializationMissingOccurrence & {
  transactionId: number;
  transactionDescription: string;
  transactionAmount: string;
  transactionStatus: TransactionStatus;
  archivedAt: Date | null;
  isIgnored: boolean;
  matchedBy: 'OCCURRENCE_KEY' | 'LEGACY_RECURRING_COMPETENCE';
};

type FixedMaterializationInconsistency = FixedMaterializationMissingOccurrence & {
  issue:
    | 'OCCURRENCE_KEY_WITHOUT_INVOICE'
    | 'OCCURRENCE_KEY_WRONG_INVOICE'
    | 'AMBIGUOUS_LEGACY_OCCURRENCES'
    | 'DUPLICATE_EXACT_AND_LEGACY_OCCURRENCES';
  transactionIds: number[];
  message: string;
};

export type CreditCardFixedMaterializationPreview = {
  accountId: number;
  invoiceId: number | null;
  referenceYear: number;
  referenceMonth: number;
  status: CreditCardInvoiceStatus;
  canMaterialize: boolean;
  reason: FixedMaterializationReason;
  expectedCount: number;
  materializedCount: number;
  ignoredCount: number;
  missingCount: number;
  inconsistencyCount: number;
  excludedUnboundedInactiveTemplateCount: number;
  warnings: string[];
  missingOccurrences: FixedMaterializationMissingOccurrence[];
  materializedOccurrences: FixedMaterializationMaterializedOccurrence[];
  inconsistentOccurrences: FixedMaterializationInconsistency[];
};

type CreditCardFixedMaterializationContext = {
  preview: CreditCardFixedMaterializationPreview;
  invoiceReference: FixedMaterializationInvoiceReference;
};

function sumProjectedTransactionAmounts(
  projectedTransactions: Array<{ amount: Prisma.Decimal | number | string | null | undefined }>
) {
  return projectedTransactions.reduce(
    (sum, transaction) => sum.plus(toDecimal(transaction.amount)),
    new Prisma.Decimal(0)
  );
}

export default class CreditCardInvoiceService {
  private static async syncInvoice(invoiceId: number) {
    const invoice = await prisma.creditCardInvoice.findUnique({
      where: { id: invoiceId },
      include: {
        payments: {
          select: {
            transactionId: true,
            paymentDate: true,
            transaction: {
              select: { status: true }
            }
          }
        }
      }
    });

    if (!invoice) {
      return null;
    }

    const totals = await calculateCreditCardInvoiceTotals(prisma, invoiceId);
    const totalAmount = totals.totalAmount;
    const completedPayments = invoice.payments
      .filter((payment) => payment.transaction.status === TransactionStatus.COMPLETED)
      .map((payment) => ({
        transactionId: payment.transactionId,
        paymentDate: payment.paymentDate
      }));
    const settlementState = resolveInvoiceSettlementState({
      closingDate: invoice.closingDate,
      dueDate: invoice.dueDate,
      existingSettledAt: invoice.settledAt,
      outstandingAmount: totals.outstandingAmount,
      externalSettlementCount: totals.externalSettlementCount,
      completedPayments
    });

    if (
      totals.transactionCount === 0 &&
      totals.paymentAmount.eq(0) &&
      totals.externalSettlementCount === 0
    ) {
      await prisma.creditCardInvoice.delete({
        where: { id: invoiceId }
      });
      return null;
    }

    return prisma.creditCardInvoice.update({
      where: { id: invoiceId },
      data: {
        totalAmount,
        ...settlementState
      },
      include: {
        account: true,
        paymentTransaction: {
          select: {
            id: true,
            description: true,
            status: true,
            effectiveDate: true,
            date: true,
            amount: true
          }
        },
        payments: {
          include: {
            transaction: {
              include: {
                fromAccount: {
                  select: { id: true, name: true }
                }
              }
            }
          },
          orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }]
        }
      }
    });
  }

  static async syncInvoicesForAccount(
    accountId: number,
    options?: { includePaid?: boolean }
  ): Promise<void> {
    const invoices = await prisma.creditCardInvoice.findMany({
      where: {
        accountId,
        ...(options?.includePaid === false
          ? {
              OR: [
                { status: { not: CreditCardInvoiceStatus.PAID } },
                {
                  paymentTransaction: {
                    is: {
                      status: { not: TransactionStatus.COMPLETED }
                    }
                  }
                }
              ]
            }
          : {})
      },
      include: {
        payments: {
          select: {
            transactionId: true,
            paymentDate: true,
            transaction: {
              select: { status: true }
            }
          }
        }
      }
    });

    if (invoices.length === 0) {
      return;
    }

    const invoiceIds = invoices.map((invoice) => invoice.id);
    const totalsByInvoiceId = await calculateCreditCardInvoiceTotalsByIds(prisma, invoiceIds);
    const writeOperations: Prisma.PrismaPromise<unknown>[] = [];

    for (const invoice of invoices) {
      const totals = totalsByInvoiceId.get(invoice.id)!;
      const totalAmount = totals.totalAmount;
      const completedPayments = invoice.payments
        .filter((payment) => payment.transaction.status === TransactionStatus.COMPLETED)
        .map((payment) => ({
          transactionId: payment.transactionId,
          paymentDate: payment.paymentDate
        }));
      const settlementState = resolveInvoiceSettlementState({
        closingDate: invoice.closingDate,
        dueDate: invoice.dueDate,
        existingSettledAt: invoice.settledAt,
        outstandingAmount: totals.outstandingAmount,
        externalSettlementCount: totals.externalSettlementCount,
        completedPayments
      });

      if (
        totals.transactionCount === 0 &&
        totals.paymentAmount.eq(0) &&
        totals.externalSettlementCount === 0
      ) {
        writeOperations.push(prisma.creditCardInvoice.delete({ where: { id: invoice.id } }));
        continue;
      }

      const hasChanges =
        !invoice.totalAmount.eq(totalAmount) ||
        invoice.paymentTransactionId !== settlementState.paymentTransactionId ||
        invoice.status !== settlementState.status ||
        invoice.settlementType !== settlementState.settlementType ||
        !sameNullableDate(invoice.settledAt, settlementState.settledAt);

      if (!hasChanges) {
        continue;
      }

      writeOperations.push(
        prisma.creditCardInvoice.update({
          where: { id: invoice.id },
          data: {
            totalAmount,
            ...settlementState
          }
        })
      );
    }

    const batchSize = 25;
    for (let index = 0; index < writeOperations.length; index += batchSize) {
      await prisma.$transaction(writeOperations.slice(index, index + batchSize));
    }
  }

  private static async getCardAccount(accountId: number, companyId: number, db: Prisma.TransactionClient = prisma): Promise<CardAccountWithConfig | null> {
    return db.financialAccount.findFirst({
      where: {
        id: accountId,
        companyId,
        type: 'CREDIT_CARD'
      },
      select: {
        id: true,
        name: true,
        type: true,
        balance: true,
        bankName: true,
        bankCode: true,
        bankId: true,
        accountNumber: true,
        creditLimit: true,
        cardColor: true,
        isActive: true,
        statementClosingDay: true,
        statementDueDay: true
      }
    });
  }

  private static buildInvoiceBucketForMonth(
    account: CardAccountWithConfig,
    referenceYear: number,
    referenceMonth: number
  ): InvoiceProjectionBucket {
    if (!account.statementClosingDay || !account.statementDueDay) {
      throw new Error('Cartão de crédito sem fechamento e vencimento configurados');
    }

    const occurrenceDate = new Date(
      referenceYear,
      referenceMonth - 1,
      1,
      12,
      0,
      0,
      0
    );
    occurrenceDate.setDate(
      Math.min(
        account.statementClosingDay,
        new Date(referenceYear, referenceMonth, 0).getDate()
      )
    );

    const reference = resolveCreditCardInvoiceReference(
      occurrenceDate,
      account.statementClosingDay,
      account.statementDueDay
    );

    return {
      referenceYear,
      referenceMonth,
      projectionKey: buildProjectionKey(referenceYear, referenceMonth),
      closingDate: reference.closingDate,
      dueDate: reference.dueDate,
      projectedTransactions: []
    };
  }

  private static async buildProjectedInvoiceBuckets(params: {
    account: CardAccountWithConfig;
    companyId: number;
    now?: Date;
    reference?: { referenceYear: number; referenceMonth: number };
    existingTx?: Prisma.TransactionClient;
  }): Promise<Map<string, InvoiceProjectionBucket>> {
    const { account, companyId, now = new Date() } = params;
    const db = params.existingTx ?? prisma;
    const window = params.reference
      ? [{ ...params.reference, projectionKey: buildProjectionKey(params.reference.referenceYear, params.reference.referenceMonth) }]
      : buildProjectionWindow(now);
    const firstWindowMonth = window[0];
    const lastWindowMonth = window[window.length - 1];
    const rangeStart = new Date(firstWindowMonth.referenceYear, firstWindowMonth.referenceMonth - 1, 1, 0, 0, 0, 0);
    const rangeEnd = new Date(lastWindowMonth.referenceYear, lastWindowMonth.referenceMonth, 0, 23, 59, 59, 999);

    const buckets = new Map<string, InvoiceProjectionBucket>(
      window.map((entry) => [
        entry.projectionKey,
        this.buildInvoiceBucketForMonth(account, entry.referenceYear, entry.referenceMonth)
      ])
    );

    const templates = await db.recurringTransaction.findMany({
      where: {
        companyId,
        isActive: true,
        frequency: RecurringFrequency.MONTHLY,
        type: TransactionType.EXPENSE,
        fromAccountId: account.id,
        startDate: { lte: rangeEnd },
        OR: [{ endDate: null }, { endDate: { gte: rangeStart } }]
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        },
        category: {
          select: {
            id: true,
            name: true,
            color: true
          }
        }
      }
    });

    if (templates.length === 0) {
      return buckets;
    }

    const projectedCandidates = templates.flatMap((template) => {
      return window.flatMap((entry) => {
        const occurrenceDate = FixedTransactionService.buildVirtualDateForMonth(
          template,
          entry.referenceYear,
          entry.referenceMonth - 1
        );

        if (template.startDate > occurrenceDate || (template.endDate && template.endDate < occurrenceDate)) {
          return [];
        }

        return [{
          template,
          occurrenceDate,
          projectionKey: entry.projectionKey,
          occurrenceKey: buildOccurrenceKeyValue(template.id, occurrenceDate)
        }];
      });
    });

    if (projectedCandidates.length === 0) {
      return buckets;
    }

    const existingOccurrences = await db.financialTransaction.findMany({
      where: {
        companyId,
        OR: [
          {
            occurrenceKey: {
              in: projectedCandidates.map((candidate) => candidate.occurrenceKey)
            }
          },
          {
            occurrenceKey: null,
            recurringTransactionId: {
              in: Array.from(new Set(
                projectedCandidates.map((candidate) => candidate.template.id)
              ))
            },
            fromAccountId: account.id,
            type: TransactionType.EXPENSE,
            OR: [
              {
                creditCardInvoice: {
                  is: {
                    accountId: account.id,
                    OR: window.map((entry) => ({
                      referenceYear: entry.referenceYear,
                      referenceMonth: entry.referenceMonth
                    }))
                  }
                }
              },
              {
                creditCardInvoiceId: null,
                date: {
                  gte: rangeStart,
                  lte: rangeEnd
                }
              }
            ]
          }
        ]
      },
      select: {
        occurrenceKey: true,
        recurringTransactionId: true,
        date: true,
        creditCardInvoice: {
          select: {
            referenceYear: true,
            referenceMonth: true
          }
        }
      }
    });

    const existingOccurrenceKeys = new Set(
      existingOccurrences
        .map((transaction) => transaction.occurrenceKey)
        .filter((occurrenceKey): occurrenceKey is string => Boolean(occurrenceKey))
    );
    const existingLegacyCompetences = new Set(
      existingOccurrences.flatMap((transaction) => {
        if (transaction.occurrenceKey || !transaction.recurringTransactionId) {
          return [];
        }

        const referenceYear = transaction.creditCardInvoice?.referenceYear
          ?? transaction.date.getFullYear();
        const referenceMonth = transaction.creditCardInvoice?.referenceMonth
          ?? transaction.date.getMonth() + 1;

        return [
          `${transaction.recurringTransactionId}:${buildProjectionKey(referenceYear, referenceMonth)}`
        ];
      })
    );

    for (const candidate of projectedCandidates) {
      if (
        existingOccurrenceKeys.has(candidate.occurrenceKey) ||
        existingLegacyCompetences.has(`${candidate.template.id}:${candidate.projectionKey}`)
      ) {
        continue;
      }

      if (!FixedTransactionService.isCreditCardFixedExpenseTemplate(candidate.template)) {
        continue;
      }

      const bucket = buckets.get(candidate.projectionKey);
      if (!bucket) {
        continue;
      }

      bucket.projectedTransactions.push({
        id: null,
        description: candidate.template.description,
        amount: candidate.template.amount.toString(),
        installmentNumber: null,
        totalInstallments: null,
        dueDate: bucket.dueDate.toISOString(),
        date: candidate.occurrenceDate.toISOString(),
        effectiveDate: null,
        isExternalCreditCardSettlement: false,
        isProjected: true,
        isFixedProjection: true,
        fixedTemplateId: candidate.template.id,
        occurrenceKey: candidate.occurrenceKey,
        category: candidate.template.category
          ? {
              id: candidate.template.category.id,
              name: candidate.template.category.name,
              color: candidate.template.category.color
            }
          : null
      });
    }

    for (const bucket of buckets.values()) {
      bucket.projectedTransactions.sort((left, right) =>
        left.description.localeCompare(right.description, 'pt-BR')
      );
    }

    return buckets;
  }

  static async getReconciliationProjectedFixed(params: {
    accountId: number; companyId: number; referenceYear: number; referenceMonth: number;
    existingTx?: Prisma.TransactionClient;
  }) {
    const { referenceYear, referenceMonth } = params;
    const account = await this.getCardAccount(params.accountId, params.companyId, params.existingTx);
    if (!account?.statementClosingDay || !account.statementDueDay) return [];
    const buckets = await this.buildProjectedInvoiceBuckets({
      account, companyId: params.companyId, reference: { referenceYear, referenceMonth }, existingTx: params.existingTx
    });
    const bucket = buckets.get(buildProjectionKey(referenceYear, referenceMonth));
    if (!bucket) return [];
    const invoiceStatus = resolveCreditCardInvoiceStatus(bucket.closingDate, false);
    return bucket.projectedTransactions.map(row => ({ ...row, invoiceStatus }));
  }

  private static async buildFixedMaterializationContext(params: {
    accountId: number;
    referenceYear: number;
    referenceMonth: number;
    companyId: number;
    now?: Date;
  }): Promise<CreditCardFixedMaterializationContext | null> {
    const { accountId, referenceYear, referenceMonth, companyId, now = new Date() } = params;
    const account = await this.getCardAccount(accountId, companyId);

    if (!account) {
      return null;
    }

    const invoice = await prisma.creditCardInvoice.findUnique({
      where: {
        unique_credit_card_invoice_reference: {
          accountId,
          referenceYear,
          referenceMonth
        }
      },
      select: {
        id: true,
        status: true,
        settlementType: true,
        closingDate: true,
        dueDate: true,
        paymentTransaction: {
          select: {
            status: true
          }
        }
      }
    });

    if (
      !invoice &&
      (!account.statementClosingDay || !account.statementDueDay)
    ) {
      throw new Error('Cartão de crédito sem fechamento e vencimento configurados');
    }

    const calculatedReference = invoice
      ? {
          referenceYear,
          referenceMonth,
          closingDate: invoice.closingDate,
          dueDate: invoice.dueDate
        }
      : buildCreditCardInvoiceReferenceForMonth(
          referenceYear,
          referenceMonth,
          account.statementClosingDay as number,
          account.statementDueDay as number
        );
    const invoiceReference: FixedMaterializationInvoiceReference = {
      ...calculatedReference,
      accountId
    };
    const invoiceIsPaid = Boolean(
      invoice && (
        invoice.status === CreditCardInvoiceStatus.PAID ||
        invoice.paymentTransaction?.status === TransactionStatus.COMPLETED ||
        invoice.settlementType === CreditCardInvoiceSettlementType.EXTERNAL
      )
    );
    const status = invoiceIsPaid
      ? CreditCardInvoiceStatus.PAID
      : resolveCreditCardInvoiceStatus(calculatedReference.closingDate, false, now);
    const occurrenceDate = new Date(calculatedReference.closingDate);
    occurrenceDate.setHours(0, 0, 0, 0);

    const templates = await prisma.recurringTransaction.findMany({
      where: {
        companyId,
        frequency: RecurringFrequency.MONTHLY,
        type: TransactionType.EXPENSE,
        fromAccountId: accountId,
        startDate: { lte: occurrenceDate },
        OR: [
          { endDate: null },
          { endDate: { gte: occurrenceDate } }
        ]
      },
      include: {
        fromAccount: {
          select: {
            id: true,
            type: true,
            statementClosingDay: true,
            statementDueDay: true
          }
        }
      },
      orderBy: { id: 'asc' }
    });
    const cardTemplates = templates.filter((template) =>
      FixedTransactionService.isCreditCardFixedExpenseTemplate(template)
    );
    // isActive=false has no historical timestamp. Only an explicit endDate is
    // evidence that an inactive template was valid for a past competence.
    const excludedUnboundedInactiveTemplates = cardTemplates.filter(
      (template) => !template.isActive && template.endDate === null
    );
    const expectedTemplates = cardTemplates.filter(
      (template) => template.isActive || template.endDate !== null
    );
    const expectedOccurrences = expectedTemplates.map((template) => ({
      template,
      templateId: template.id,
      description: template.description,
      amount: template.amount.toString(),
      occurrenceKey: buildOccurrenceKeyValue(template.id, occurrenceDate),
      occurrenceDate,
      templateIsActive: template.isActive
    }));

    let existingOccurrences: Array<{
      id: number;
      description: string;
      amount: Prisma.Decimal;
      date: Date;
      status: TransactionStatus;
      recurringTransactionId: number | null;
      occurrenceKey: string | null;
      archivedAt: Date | null;
      creditCardInvoiceId: number | null;
      creditCardInvoice: {
        id: number;
        accountId: number;
        referenceYear: number;
        referenceMonth: number;
      } | null;
    }> = [];

    if (expectedOccurrences.length > 0) {
      const referenceMonthStart = new Date(referenceYear, referenceMonth - 1, 1, 0, 0, 0, 0);
      const referenceMonthEnd = new Date(referenceYear, referenceMonth, 0, 23, 59, 59, 999);
      const templateIds = expectedOccurrences.map((occurrence) => occurrence.templateId);

      existingOccurrences = await prisma.financialTransaction.findMany({
        where: {
          companyId,
          OR: [
            {
              occurrenceKey: {
                in: expectedOccurrences.map((occurrence) => occurrence.occurrenceKey)
              }
            },
            {
              occurrenceKey: null,
              recurringTransactionId: { in: templateIds },
              fromAccountId: accountId,
              type: TransactionType.EXPENSE,
              OR: [
                {
                  creditCardInvoice: {
                    is: {
                      accountId,
                      referenceYear,
                      referenceMonth
                    }
                  }
                },
                {
                  creditCardInvoiceId: null,
                  date: {
                    gte: referenceMonthStart,
                    lte: referenceMonthEnd
                  }
                }
              ]
            }
          ]
        },
        select: {
          id: true,
          description: true,
          amount: true,
          date: true,
          status: true,
          recurringTransactionId: true,
          occurrenceKey: true,
          archivedAt: true,
          creditCardInvoiceId: true,
          creditCardInvoice: {
            select: {
              id: true,
              accountId: true,
              referenceYear: true,
              referenceMonth: true
            }
          }
        },
        orderBy: { id: 'asc' }
      });
    }

    const exactByOccurrenceKey = new Map<string, (typeof existingOccurrences)[number]>();
    const legacyByTemplateId = new Map<number, Array<(typeof existingOccurrences)[number]>>();

    for (const transaction of existingOccurrences) {
      if (transaction.occurrenceKey && !exactByOccurrenceKey.has(transaction.occurrenceKey)) {
        exactByOccurrenceKey.set(transaction.occurrenceKey, transaction);
      }

      if (
        !transaction.occurrenceKey &&
        transaction.recurringTransactionId
      ) {
        const occurrences = legacyByTemplateId.get(transaction.recurringTransactionId) ?? [];
        occurrences.push(transaction);
        legacyByTemplateId.set(transaction.recurringTransactionId, occurrences);
      }
    }

    const missingOccurrences: FixedMaterializationMissingOccurrence[] = [];
    const materializedOccurrences: FixedMaterializationMaterializedOccurrence[] = [];
    const inconsistentOccurrences: FixedMaterializationInconsistency[] = [];

    for (const expected of expectedOccurrences) {
      const exact = exactByOccurrenceKey.get(expected.occurrenceKey);
      const legacy = legacyByTemplateId.get(expected.templateId) ?? [];
      const materialized = exact ?? legacy[0];
      const occurrenceIdentity = {
        templateId: expected.templateId,
        description: expected.description,
        amount: expected.amount,
        occurrenceKey: expected.occurrenceKey,
        occurrenceDate: expected.occurrenceDate,
        templateIsActive: expected.templateIsActive
      };

      if (!materialized) {
        missingOccurrences.push(occurrenceIdentity);
        continue;
      }

      if (exact) {
        if (!exact.creditCardInvoice) {
          inconsistentOccurrences.push({
            ...occurrenceIdentity,
            issue: 'OCCURRENCE_KEY_WITHOUT_INVOICE',
            transactionIds: [exact.id],
            message: 'A ocorrencia possui a chave esperada, mas nao esta vinculada a uma fatura'
          });
        } else if (
          exact.creditCardInvoice.accountId !== accountId ||
          exact.creditCardInvoice.referenceYear !== referenceYear ||
          exact.creditCardInvoice.referenceMonth !== referenceMonth
        ) {
          inconsistentOccurrences.push({
            ...occurrenceIdentity,
            issue: 'OCCURRENCE_KEY_WRONG_INVOICE',
            transactionIds: [exact.id],
            message: 'A ocorrencia possui a chave esperada, mas esta vinculada a outro cartao ou competencia'
          });
        } else if (legacy.length > 0) {
          inconsistentOccurrences.push({
            ...occurrenceIdentity,
            issue: 'DUPLICATE_EXACT_AND_LEGACY_OCCURRENCES',
            transactionIds: [exact.id, ...legacy.map((occurrence) => occurrence.id)],
            message: 'Existem ocorrencias exata e legada para o mesmo template e competencia'
          });
        }
      } else if (legacy.length > 1) {
        inconsistentOccurrences.push({
          ...occurrenceIdentity,
          issue: 'AMBIGUOUS_LEGACY_OCCURRENCES',
          transactionIds: legacy.map((occurrence) => occurrence.id),
          message: 'Existem multiplas ocorrencias legadas para o mesmo template e competencia'
        });
      }

      materializedOccurrences.push({
        ...occurrenceIdentity,
        transactionId: materialized.id,
        transactionDescription: materialized.description,
        transactionAmount: materialized.amount.toString(),
        transactionStatus: materialized.status,
        archivedAt: materialized.archivedAt,
        isIgnored: Boolean(materialized.archivedAt),
        matchedBy: exact ? 'OCCURRENCE_KEY' : 'LEGACY_RECURRING_COMPETENCE'
      });
    }

    const missingCount = missingOccurrences.length;
    const canMaterialize =
      account.isActive &&
      status === CreditCardInvoiceStatus.CLOSED &&
      missingCount > 0;
    const reason: FixedMaterializationReason = status === CreditCardInvoiceStatus.OPEN
      ? 'INVOICE_OPEN'
      : status === CreditCardInvoiceStatus.PAID
        ? 'INVOICE_PAID'
        : missingCount === 0
          ? 'NOTHING_TO_MATERIALIZE'
          : !account.isActive
            ? 'ACCOUNT_INACTIVE'
            : 'READY';

    return {
      invoiceReference,
      preview: {
        accountId,
        invoiceId: invoice?.id ?? null,
        referenceYear,
        referenceMonth,
        status,
        canMaterialize,
        reason,
        expectedCount: expectedOccurrences.length,
        materializedCount: materializedOccurrences.length,
        ignoredCount: materializedOccurrences.filter((occurrence) => occurrence.isIgnored).length,
        missingCount,
        inconsistencyCount: inconsistentOccurrences.length,
        excludedUnboundedInactiveTemplateCount: excludedUnboundedInactiveTemplates.length,
        warnings: excludedUnboundedInactiveTemplates.length > 0
          ? [
              'Templates inativos sem data final foram excluidos porque nao ha historico suficiente para confirmar sua vigencia nesta competencia'
            ]
          : [],
        missingOccurrences,
        materializedOccurrences,
        inconsistentOccurrences
      }
    };
  }

  static async getFixedMaterializationPreview(params: {
    accountId: number;
    referenceYear: number;
    referenceMonth: number;
    companyId: number;
  }): Promise<CreditCardFixedMaterializationPreview | null> {
    const context = await this.buildFixedMaterializationContext(params);
    return context?.preview ?? null;
  }

  static async materializeMissingFixedOccurrences(params: {
    accountId: number;
    referenceYear: number;
    referenceMonth: number;
    companyId: number;
    userId: number;
  }) {
    const context = await this.buildFixedMaterializationContext(params);

    if (!context) {
      return null;
    }

    if (context.preview.status === CreditCardInvoiceStatus.OPEN) {
      throw new Error('A fatura ainda esta aberta e nao pode materializar transacoes fixas');
    }

    if (context.preview.status === CreditCardInvoiceStatus.PAID) {
      throw new Error('A fatura ja esta paga e nao pode materializar transacoes fixas');
    }

    if (context.preview.reason === 'ACCOUNT_INACTIVE') {
      throw new Error('O cartao de credito esta inativo e nao pode receber materializacoes');
    }

    let createdCount = 0;
    const errors: Array<{
      templateId: number;
      description: string;
      occurrenceKey: string;
      error: string;
    }> = [];
    const attemptedCount = context.preview.missingOccurrences.length;

    for (const occurrence of context.preview.missingOccurrences) {
      try {
        const result = await FixedTransactionService.materializeOccurrence({
          templateId: occurrence.templateId,
          occurrenceDate: context.invoiceReference.closingDate,
          companyId: params.companyId,
          userId: params.userId,
          creditCardInvoiceReference: context.invoiceReference,
          allowInactiveTemplate: true
        });

        if (result.created) {
          createdCount += 1;
        }
      } catch (error: any) {
        errors.push({
          templateId: occurrence.templateId,
          description: occurrence.description,
          occurrenceKey: occurrence.occurrenceKey,
          error: error?.message ?? String(error)
        });
      }
    }

    const refreshed = await this.buildFixedMaterializationContext(params);

    if (!refreshed) {
      return null;
    }

    return {
      ...refreshed.preview,
      attemptedCount,
      createdCount,
      failedCount: errors.length,
      errors
    };
  }

  static async createInvoiceCredit(params: {
    invoiceId: number;
    description: string;
    amount: number | string;
    date: Date;
    creditKind: CreditCardCreditKind;
    refundOfTransactionId?: number | null;
    categoryId?: number | null;
    notes?: string;
    companyId: number;
    userId: number;
  }) {
    const invoice = await prisma.creditCardInvoice.findFirst({
      where: {
        id: params.invoiceId,
        account: { companyId: params.companyId }
      },
      include: {
        paymentTransaction: {
          select: { id: true, status: true }
        },
        account: {
          select: { id: true, isActive: true, type: true }
        }
      }
    });
    if (!invoice) {
      throw new Error('Fatura nao encontrada');
    }
    if (
      invoice.status === CreditCardInvoiceStatus.PAID ||
      invoice.paymentTransaction?.status === TransactionStatus.COMPLETED
    ) {
      throw new Error('Nao e possivel adicionar credito a uma fatura paga');
    }
    if (!invoice.account.isActive || invoice.account.type !== 'CREDIT_CARD') {
      throw new Error('Cartao de credito inativo ou invalido');
    }

    const activeReconciliation = await prisma.creditCardReconciliationSession.findFirst({
      where: {
        accountId: invoice.accountId,
        referenceYear: invoice.referenceYear,
        referenceMonth: invoice.referenceMonth,
        activeMutationToken: { not: null },
        activeMutationAt: {
          gt: new Date(Date.now() - CREDIT_CARD_RECONCILIATION_MUTATION_TTL_MS)
        }
      },
      select: { id: true }
    });
    if (activeReconciliation) {
      throw new Error(
        'A conciliacao desta fatura esta em processamento. Aguarde antes de adicionar o credito.'
      );
    }

    return FinancialTransactionService.createCreditCardCredit({
      description: params.description,
      amount: params.amount,
      date: params.date,
      creditKind: params.creditKind,
      refundOfTransactionId: params.refundOfTransactionId ?? null,
      categoryId: params.categoryId ?? null,
      notes: params.notes,
      accountId: invoice.accountId,
      invoiceReference: {
        referenceYear: invoice.referenceYear,
        referenceMonth: invoice.referenceMonth,
        closingDate: invoice.closingDate,
        dueDate: invoice.dueDate
      },
      companyId: params.companyId,
      createdBy: params.userId
    });
  }

  static async listRefundablePurchases(params: {
    accountId: number;
    companyId: number;
    search?: string | null;
  }) {
    const search = params.search?.trim() || '';
    const purchases = await prisma.financialTransaction.findMany({
      where: {
        companyId: params.companyId,
        fromAccountId: params.accountId,
        fromAccount: {
          type: AccountType.CREDIT_CARD,
          isActive: true
        },
        type: TransactionType.EXPENSE,
        status: { not: TransactionStatus.CANCELED },
        archivedAt: null,
        isExternalCreditCardSettlement: false,
        ...(search
          ? { description: { contains: search, mode: 'insensitive' as const } }
          : {})
      },
      select: {
        id: true,
        description: true,
        amount: true,
        date: true,
        installmentNumber: true,
        totalInstallments: true,
        category: {
          select: { id: true, name: true, color: true }
        },
        creditCardInvoice: {
          select: {
            referenceYear: true,
            referenceMonth: true,
            status: true
          }
        },
        refundCredits: {
          where: {
            creditCardCreditKind: CreditCardCreditKind.REFUND,
            status: TransactionStatus.COMPLETED,
            archivedAt: null
          },
          select: { amount: true }
        }
      },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      take: 200
    });

    return purchases
      .map((purchase) => {
        const refundedAmount = purchase.refundCredits.reduce(
          (sum, credit) => sum.plus(credit.amount),
          new Prisma.Decimal(0)
        );
        const remainingAmount = purchase.amount.minus(refundedAmount);

        return {
          id: purchase.id,
          description: purchase.description,
          amount: purchase.amount.toString(),
          refundedAmount: refundedAmount.toString(),
          remainingAmount: remainingAmount.toString(),
          date: purchase.date,
          installmentNumber: purchase.installmentNumber,
          totalInstallments: purchase.totalInstallments,
          category: purchase.category,
          creditCardInvoice: purchase.creditCardInvoice
        };
      })
      .filter((purchase) => new Prisma.Decimal(purchase.remainingAmount).gt(0))
      .slice(0, 50);
  }

  static async listCreditCards(params: {
    companyId: number;
    accountIds?: number[];
  }) {
    if (params.accountIds && params.accountIds.length === 0) {
      return [];
    }

    const cards = await prisma.financialAccount.findMany({
      where: {
        companyId: params.companyId,
        type: 'CREDIT_CARD',
        ...(params.accountIds && params.accountIds.length > 0
          ? { id: { in: params.accountIds } }
          : {})
      },
      include: {
        bank: true
      },
      orderBy: { name: 'asc' }
    });

    if (cards.length === 0) {
      return [];
    }

    const cardIds = cards.map((card) => card.id);
    const accessibleIds = params.accountIds && new Set(params.accountIds);
    const nextInvoices = await prisma.creditCardInvoice.findMany({
      where: {
        accountId: {
          in: cardIds
        },
        status: {
          not: CreditCardInvoiceStatus.PAID
        }
      },
      orderBy: [
        { accountId: 'asc' },
        { dueDate: 'asc' },
        { referenceYear: 'asc' },
        { referenceMonth: 'asc' }
      ]
    });
    const nextInvoiceByAccountId = new Map<number, (typeof nextInvoices)[number]>();

    for (const invoice of nextInvoices) {
      if (!nextInvoiceByAccountId.has(invoice.accountId)) {
        nextInvoiceByAccountId.set(invoice.accountId, invoice);
      }
    }

    const projectedSubtotalByInvoiceKey = new Map<string, Prisma.Decimal>();

    await Promise.all(
      cards.map(async (card) => {
        const nextInvoice = nextInvoiceByAccountId.get(card.id);
        if (!nextInvoice || !card.statementClosingDay || !card.statementDueDay) {
          return;
        }

        const projectionKey = buildProjectionKey(
          nextInvoice.referenceYear,
          nextInvoice.referenceMonth
        );
        const projectedBucket = (await this.buildProjectedInvoiceBuckets({
          account: card as CardAccountWithConfig,
          companyId: params.companyId
        })).get(projectionKey);

        if (!projectedBucket || projectedBucket.projectedTransactions.length === 0) {
          return;
        }

        projectedSubtotalByInvoiceKey.set(
          `${card.id}:${projectionKey}`,
          sumProjectedTransactionAmounts(projectedBucket.projectedTransactions)
        );
      })
    );

    const result = [];

    for (const card of cards) {
      const nextInvoice = nextInvoiceByAccountId.get(card.id) || null;
      const nextInvoiceProjectionKey = nextInvoice
        ? buildProjectionKey(nextInvoice.referenceYear, nextInvoice.referenceMonth)
        : null;
      const projectedSubtotal = nextInvoiceProjectionKey
        ? projectedSubtotalByInvoiceKey.get(`${card.id}:${nextInvoiceProjectionKey}`) ??
          new Prisma.Decimal(0)
        : new Prisma.Decimal(0);

      const balance = normalizeMoney(card.balance);
      const creditLimit = normalizeMoney(card.creditLimit);
      const usedLimit = Math.abs(Math.min(balance, 0));
      const availableLimit = card.creditLimit === null
        ? null
        : creditLimit - usedLimit;

      result.push({
        ...card,
        creditCardPaymentAccountId:
          accessibleIds && card.creditCardPaymentAccountId && !accessibleIds.has(card.creditCardPaymentAccountId)
            ? null
            : card.creditCardPaymentAccountId,
        bank: card.bank
          ? {
              ...card.bank,
              iconPath: getBankIconPath(card.bank.iconSlug)
            }
          : null,
        availableLimit,
        usedLimit,
        nextInvoice: nextInvoice
          ? {
              ...nextInvoice,
              itemsSubtotal: nextInvoice.totalAmount.toString(),
              fixedSubtotal: projectedSubtotal.toString(),
              totalAmount: toDecimal(nextInvoice.totalAmount).plus(projectedSubtotal).toString(),
              hasProjectedTransactions: projectedSubtotal.gt(0),
              displayStatus: getDerivedInvoiceStatus(nextInvoice.status, nextInvoice.dueDate)
            }
          : null
      });
    }

    return result;
  }

  static async listInvoicesByAccount(params: {
    accountId: number;
    companyId: number;
    includePaid?: boolean;
  }) {
    const card = await this.getCardAccount(params.accountId, params.companyId);
    if (!card) {
      return [];
    }

    const includePaid = params.includePaid ?? true;

    await this.syncInvoicesForAccount(params.accountId, { includePaid });

    const [invoices, projectedBuckets] = await Promise.all([
      prisma.creditCardInvoice.findMany({
        where: {
          accountId: params.accountId,
          ...(includePaid
            ? {}
            : { status: { not: CreditCardInvoiceStatus.PAID } }),
          account: {
            companyId: params.companyId
          }
        },
        include: {
          paymentTransaction: {
            select: {
              id: true,
              description: true,
              status: true,
              effectiveDate: true,
              date: true,
              amount: true
            }
          },
          payments: {
            select: {
              id: true,
              transactionId: true,
              amount: true,
              paymentDate: true,
              transaction: {
                select: { status: true }
              }
            },
            orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }]
          },
          _count: {
            select: {
              transactions: true
            }
          }
        },
        orderBy: [
          { referenceYear: 'desc' },
          { referenceMonth: 'desc' }
        ]
      }),
      this.buildProjectedInvoiceBuckets({
        account: card,
        companyId: params.companyId
      })
    ]);

    const [externalSettlements, totalsByInvoiceId] = invoices.length === 0
      ? [[], new Map<number, Awaited<ReturnType<typeof calculateCreditCardInvoiceTotals>>>()]
      : await Promise.all([
        prisma.financialTransaction.groupBy({
          by: ['creditCardInvoiceId'],
          where: {
            creditCardInvoiceId: {
              in: invoices.map((invoice) => invoice.id)
            },
            type: TransactionType.EXPENSE,
            status: TransactionStatus.COMPLETED,
            isExternalCreditCardSettlement: true
          },
          _sum: {
            amount: true
          },
          _count: {
            _all: true
          }
        }),
        calculateCreditCardInvoiceTotalsByIds(
          prisma,
          invoices.map((invoice) => invoice.id)
        )
      ]);

    const externalSettlementMap = new Map(
      externalSettlements.map((item) => [
        item.creditCardInvoiceId,
        {
          amount: item._sum.amount?.toString() || '0',
          count: item._count._all
        }
      ])
    );

    const mergedInvoices = new Map<string, any>();

    for (const invoice of invoices) {
      const projectionKey = buildProjectionKey(invoice.referenceYear, invoice.referenceMonth);
      const projectedTransactions = projectedBuckets.get(projectionKey)?.projectedTransactions ?? [];
      const fixedSubtotalValue = sumProjectedTransactionAmounts(projectedTransactions);
      const totals = totalsByInvoiceId.get(invoice.id);

      mergedInvoices.set(projectionKey, {
        ...invoice,
        projectionKey,
        isProjected: false,
        hasProjectedTransactions: projectedTransactions.length > 0,
        itemsSubtotal: invoice.totalAmount.toString(),
        chargeAmount: totals?.chargeAmount.toString() || '0',
        creditAmount: totals?.creditAmount.toString() || '0',
        paymentAmount: totals?.paymentAmount.toString() || '0',
        outstandingAmount: totals?.outstandingAmount.toString() || '0',
        hasPayments: (totals?.paymentAmount ?? new Prisma.Decimal(0)).gt(0),
        fixedSubtotal: fixedSubtotalValue.toString(),
        totalAmount: toDecimal(invoice.totalAmount).plus(fixedSubtotalValue).toString(),
        itemCount: invoice._count.transactions,
        fixedItemCount: projectedTransactions.length,
        displayStatus: getDerivedInvoiceStatus(invoice.status, invoice.dueDate),
        externalSettledAmount: externalSettlementMap.get(invoice.id)?.amount || '0',
        hasExternalSettlements: (externalSettlementMap.get(invoice.id)?.count || 0) > 0
      });
    }

    for (const bucket of projectedBuckets.values()) {
      if (mergedInvoices.has(bucket.projectionKey) || bucket.projectedTransactions.length === 0) {
        continue;
      }

      const fixedSubtotalValue = sumProjectedTransactionAmounts(bucket.projectedTransactions);
      const status = resolveCreditCardInvoiceStatus(bucket.closingDate, false);

      mergedInvoices.set(bucket.projectionKey, {
        id: null,
        accountId: card.id,
        referenceYear: bucket.referenceYear,
        referenceMonth: bucket.referenceMonth,
        closingDate: bucket.closingDate,
        dueDate: bucket.dueDate,
        status,
        settlementType: null,
        settledAt: null,
        paymentTransaction: null,
        payments: [],
        projectionKey: bucket.projectionKey,
        isProjected: true,
        hasProjectedTransactions: true,
        itemsSubtotal: '0',
        chargeAmount: '0',
        creditAmount: '0',
        paymentAmount: '0',
        outstandingAmount: fixedSubtotalValue.toString(),
        hasPayments: false,
        fixedSubtotal: fixedSubtotalValue.toString(),
        totalAmount: fixedSubtotalValue.toString(),
        itemCount: 0,
        fixedItemCount: bucket.projectedTransactions.length,
        displayStatus: getDerivedInvoiceStatus(status, bucket.dueDate),
        externalSettledAmount: '0',
        hasExternalSettlements: false
      });
    }

    return [...mergedInvoices.values()].sort((left, right) => {
      if (left.referenceYear !== right.referenceYear) {
        return right.referenceYear - left.referenceYear;
      }

      if (left.referenceMonth !== right.referenceMonth) {
        return right.referenceMonth - left.referenceMonth;
      }

      return new Date(right.dueDate).getTime() - new Date(left.dueDate).getTime();
    });
  }

  static async getInvoiceById(invoiceId: number, companyId: number, includeProjected = true) {
    const synced = await this.syncInvoice(invoiceId);
    if (!synced) {
      return null;
    }

    const invoice = await prisma.creditCardInvoice.findFirst({
      where: {
        id: invoiceId,
        account: {
          companyId
        }
      },
      include: {
        account: true,
        paymentTransaction: {
          select: {
            id: true,
            description: true,
            status: true,
            effectiveDate: true,
            date: true,
            amount: true,
            fromAccount: {
              select: {
                id: true,
                name: true
              }
            }
          }
        },
        payments: {
          include: {
            transaction: {
              select: {
                id: true,
                description: true,
                status: true,
                effectiveDate: true,
                date: true,
                amount: true,
                notes: true,
                fromAccount: {
                  select: {
                    id: true,
                    name: true
                  }
                }
              }
            }
          },
          orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }]
        },
        transactions: {
          include: {
            category: {
              select: {
                id: true,
                name: true,
                color: true
              }
            },
            refundOfTransaction: {
              select: {
                id: true,
                description: true,
                amount: true,
                date: true,
                installmentNumber: true,
                totalInstallments: true,
                category: {
                  select: { id: true, name: true, color: true }
                },
                creditCardInvoice: {
                  select: { referenceYear: true, referenceMonth: true }
                }
              }
            },
            refundCredits: {
              where: {
                creditCardCreditKind: CreditCardCreditKind.REFUND,
                status: TransactionStatus.COMPLETED,
                archivedAt: null
              },
              select: {
                id: true,
                amount: true,
                date: true,
                creditCardInvoice: {
                  select: { referenceYear: true, referenceMonth: true }
                }
              }
            },
            creditCardAnticipationItem: {
              include: {
                anticipation: {
                  select: {
                    id: true,
                    anticipatedAt: true,
                    discountAmount: true
                  }
                }
              }
            }
          },
          orderBy: [
            { installmentNumber: 'asc' },
            { id: 'asc' }
          ]
        }
      }
    });

    if (!invoice) {
      return null;
    }

    const externalSettledAmount = invoice.transactions
      .filter((transaction) => transaction.isExternalCreditCardSettlement)
      .reduce((sum, transaction) => sum.plus(transaction.amount), new Prisma.Decimal(0));
    const totals = await calculateCreditCardInvoiceTotals(prisma, invoice.id);
    const projectionKey = buildProjectionKey(invoice.referenceYear, invoice.referenceMonth);
    const shouldIncludeProjected =
      includeProjected &&
      isProjectionInWindow(invoice.referenceYear, invoice.referenceMonth) &&
      invoice.account.type === 'CREDIT_CARD';
    const projectedTransactions = shouldIncludeProjected
      ? (await this.buildProjectedInvoiceBuckets({
          account: invoice.account as CardAccountWithConfig,
          companyId
        })).get(projectionKey)?.projectedTransactions ?? []
      : [];
    const fixedSubtotalValue = sumProjectedTransactionAmounts(projectedTransactions);
    const chargeAmount = invoice.transactions
      .filter(
        (transaction) =>
          transaction.type === TransactionType.EXPENSE &&
          transaction.status === TransactionStatus.COMPLETED
      )
      .reduce((sum, transaction) => sum.plus(transaction.amount), new Prisma.Decimal(0));
    const creditAmount = invoice.transactions
      .filter(
        (transaction) =>
          transaction.type === TransactionType.INCOME &&
          transaction.creditCardCreditKind !== null &&
          transaction.status === TransactionStatus.COMPLETED
      )
      .reduce((sum, transaction) => sum.plus(transaction.amount), new Prisma.Decimal(0));
    const realTransactions = invoice.transactions.map((transaction) => {
      const refundedAmount = transaction.refundCredits.reduce(
        (sum, credit) => sum.plus(credit.amount),
        new Prisma.Decimal(0)
      );
      const refundStatus = refundedAmount.eq(0)
        ? null
        : refundedAmount.gte(transaction.amount)
          ? 'REFUNDED'
          : 'PARTIALLY_REFUNDED';

      return {
        ...transaction,
        refundedAmount: refundedAmount.toString(),
        refundStatus,
        isProjected: false,
        isFixedProjection: false,
        fixedTemplateId: null
      };
    });

    return {
      ...invoice,
      projectionKey,
      isProjected: false,
      hasProjectedTransactions: projectedTransactions.length > 0,
      itemsSubtotal: invoice.totalAmount.toString(),
      chargeAmount: chargeAmount.toString(),
      creditAmount: creditAmount.toString(),
      paymentAmount: totals.paymentAmount.toString(),
      outstandingAmount: totals.outstandingAmount.toString(),
      hasPayments: totals.paymentAmount.gt(0),
      fixedSubtotal: fixedSubtotalValue.toString(),
      totalAmount: toDecimal(invoice.totalAmount).plus(fixedSubtotalValue).toString(),
      itemCount: invoice.transactions.length,
      fixedItemCount: projectedTransactions.length,
      transactions: [
        ...realTransactions,
        ...projectedTransactions
      ],
      displayStatus: getDerivedInvoiceStatus(invoice.status, invoice.dueDate),
      externalSettledAmount: externalSettledAmount.toString(),
      hasExternalSettlements: externalSettledAmount.gt(0)
    };
  }

  static async getProjectedInvoiceByKey(params: {
    accountId: number;
    projectionKey: string;
    companyId: number;
  }) {
    const { referenceYear, referenceMonth } = parseProjectionKey(params.projectionKey);
    const card = await this.getCardAccount(params.accountId, params.companyId);

    if (!card) {
      return null;
    }

    const projectedBuckets = await this.buildProjectedInvoiceBuckets({
      account: card,
      companyId: params.companyId
    });
    const bucket = projectedBuckets.get(params.projectionKey);

    if (!bucket || bucket.projectedTransactions.length === 0) {
      return null;
    }

    const fixedSubtotalValue = sumProjectedTransactionAmounts(bucket.projectedTransactions);
    const status = resolveCreditCardInvoiceStatus(bucket.closingDate, false);

    return {
      id: null,
      accountId: card.id,
      referenceYear,
      referenceMonth,
      closingDate: bucket.closingDate,
      dueDate: bucket.dueDate,
      status,
      displayStatus: getDerivedInvoiceStatus(status, bucket.dueDate),
      settlementType: null,
      settledAt: null,
      paymentTransaction: null,
      payments: [],
      account: card,
      projectionKey: params.projectionKey,
      isProjected: true,
      hasProjectedTransactions: true,
      itemsSubtotal: '0',
      chargeAmount: '0',
      creditAmount: '0',
      paymentAmount: '0',
      outstandingAmount: fixedSubtotalValue.toString(),
      hasPayments: false,
      fixedSubtotal: fixedSubtotalValue.toString(),
      totalAmount: fixedSubtotalValue.toString(),
      itemCount: 0,
      fixedItemCount: bucket.projectedTransactions.length,
      externalSettledAmount: '0',
      hasExternalSettlements: false,
      transactions: bucket.projectedTransactions
    };
  }

  static async listInstallmentAnticipationCandidates(params: {
    invoiceId: number;
    companyId: number;
  }) {
    await this.syncInvoice(params.invoiceId);
    const invoice = await prisma.creditCardInvoice.findFirst({
      where: {
        id: params.invoiceId,
        account: { companyId: params.companyId }
      },
      select: {
        id: true,
        accountId: true,
        referenceYear: true,
        referenceMonth: true,
        status: true
      }
    });

    if (!invoice) {
      throw new Error('Fatura nao encontrada');
    }
    if (invoice.status !== CreditCardInvoiceStatus.OPEN) {
      throw new Error('Parcelas so podem ser antecipadas para a fatura aberta atual');
    }

    const candidates = await prisma.financialTransaction.findMany({
      where: {
        companyId: params.companyId,
        fromAccountId: invoice.accountId,
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        archivedAt: null,
        isExternalCreditCardSettlement: false,
        purchaseGroupId: { not: null },
        // Individual installments already reported by the bank cannot be anticipated again.
        OR: [{ importSourceType: null }, { importSourceType: { not: 'OPEN_FINANCE' } }],
        creditCardAnticipationItem: null,
        creditCardInvoice: {
          is: {
            accountId: invoice.accountId,
            status: { not: CreditCardInvoiceStatus.PAID },
            OR: [
              { referenceYear: { gt: invoice.referenceYear } },
              {
                referenceYear: invoice.referenceYear,
                referenceMonth: { gt: invoice.referenceMonth }
              }
            ]
          }
        }
      },
      select: {
        id: true,
        description: true,
        amount: true,
        installmentNumber: true,
        totalInstallments: true,
        purchaseGroupId: true,
        scheduledDate: true,
        category: {
          select: { id: true, name: true, color: true }
        },
        creditCardInvoice: {
          select: {
            id: true,
            referenceYear: true,
            referenceMonth: true,
            dueDate: true
          }
        }
      },
      orderBy: [
        { scheduledDate: 'asc' },
        { purchaseGroupId: 'asc' },
        { installmentNumber: 'asc' },
        { id: 'asc' }
      ]
    });

    return candidates.map((candidate) => ({
      ...candidate,
      amount: candidate.amount.toString()
    }));
  }

  static async anticipateInstallments(params: {
    invoiceId: number;
    transactionIds: number[];
    anticipatedAt?: Date;
    discountAmount?: number | string;
    notes?: string;
    companyId: number;
    userId: number;
  }) {
    const uniqueTransactionIds = Array.from(new Set(params.transactionIds));
    if (uniqueTransactionIds.length === 0) {
      throw new Error('Selecione ao menos uma parcela futura para antecipar');
    }

    await this.syncInvoice(params.invoiceId);
    const anticipatedAt = params.anticipatedAt ?? new Date();
    const discountAmount = toDecimal(params.discountAmount ?? 0);
    if (discountAmount.lt(0)) {
      throw new Error('O desconto da antecipacao nao pode ser negativo');
    }

    const result = await prisma.$transaction(async (tx) => {
      const targetInvoice = await tx.creditCardInvoice.findFirst({
        where: {
          id: params.invoiceId,
          account: { companyId: params.companyId }
        },
        include: {
          account: {
            select: { id: true, name: true }
          }
        }
      });
      if (!targetInvoice) {
        throw new Error('Fatura nao encontrada');
      }
      if (targetInvoice.status !== CreditCardInvoiceStatus.OPEN) {
        throw new Error('Parcelas so podem ser antecipadas para uma fatura aberta');
      }

      await tx.$queryRaw`
        SELECT id
        FROM "FinancialAccount"
        WHERE id = ${targetInvoice.accountId}
        FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT id
        FROM "CreditCardInvoice"
        WHERE id = ${targetInvoice.id}
        FOR UPDATE
      `;

      const candidates = await tx.financialTransaction.findMany({
        where: {
          id: { in: uniqueTransactionIds },
          companyId: params.companyId,
          fromAccountId: targetInvoice.accountId,
          type: TransactionType.EXPENSE,
          status: TransactionStatus.COMPLETED,
          archivedAt: null,
          isExternalCreditCardSettlement: false,
          purchaseGroupId: { not: null },
          OR: [{ importSourceType: null }, { importSourceType: { not: 'OPEN_FINANCE' } }],
          creditCardAnticipationItem: null,
          creditCardInvoice: {
            is: {
              accountId: targetInvoice.accountId,
              status: { not: CreditCardInvoiceStatus.PAID },
              OR: [
                { referenceYear: { gt: targetInvoice.referenceYear } },
                {
                  referenceYear: targetInvoice.referenceYear,
                  referenceMonth: { gt: targetInvoice.referenceMonth }
                }
              ]
            }
          }
        },
        include: {
          creditCardInvoice: {
            select: {
              id: true,
              referenceYear: true,
              referenceMonth: true,
              dueDate: true
            }
          }
        }
      });

      if (candidates.length !== uniqueTransactionIds.length) {
        throw new Error('Uma ou mais parcelas nao estao mais disponiveis para antecipacao');
      }

      const anticipatedTotal = candidates.reduce(
        (sum, candidate) => sum.plus(candidate.amount),
        new Prisma.Decimal(0)
      );
      if (discountAmount.gt(anticipatedTotal)) {
        throw new Error('O desconto nao pode exceder o total das parcelas antecipadas');
      }

      const anticipation = await tx.creditCardInstallmentAnticipation.create({
        data: {
          accountId: targetInvoice.accountId,
          targetInvoiceId: targetInvoice.id,
          anticipatedAt,
          discountAmount,
          notes: params.notes,
          createdBy: params.userId
        }
      });

      await tx.creditCardInstallmentAnticipationItem.createMany({
        data: candidates.map((candidate) => ({
          anticipationId: anticipation.id,
          transactionId: candidate.id,
          originalReferenceYear: candidate.creditCardInvoice!.referenceYear,
          originalReferenceMonth: candidate.creditCardInvoice!.referenceMonth,
          originalDueDate: candidate.creditCardInvoice!.dueDate,
          amount: candidate.amount
        }))
      });

      await tx.financialTransaction.updateMany({
        where: { id: { in: uniqueTransactionIds } },
        data: {
          creditCardInvoiceId: targetInvoice.id,
          dueDate: targetInvoice.dueDate
        }
      });

      let discountTransactionId: number | null = null;
      if (discountAmount.gt(0)) {
        const discountTransaction = await FinancialTransactionService.createCreditCardCredit({
          description: 'Desconto por antecipacao de parcelas',
          amount: discountAmount.toString(),
          date: anticipatedAt,
          creditKind: CreditCardCreditKind.ANTICIPATION_DISCOUNT,
          notes: params.notes,
          accountId: targetInvoice.accountId,
          invoiceReference: {
            referenceYear: targetInvoice.referenceYear,
            referenceMonth: targetInvoice.referenceMonth,
            closingDate: targetInvoice.closingDate,
            dueDate: targetInvoice.dueDate
          },
          companyId: params.companyId,
          createdBy: params.userId
        }, tx);
        discountTransactionId = discountTransaction.id;
        await tx.creditCardInstallmentAnticipation.update({
          where: { id: anticipation.id },
          data: { discountTransactionId }
        });
      }

      return {
        anticipationId: anticipation.id,
        sourceInvoiceIds: Array.from(new Set(
          candidates.map((candidate) => candidate.creditCardInvoice!.id)
        )),
        anticipatedTotal,
        discountTransactionId
      };
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000,
      maxWait: 10000
    });

    for (const invoiceId of [...result.sourceInvoiceIds, params.invoiceId]) {
      await this.syncInvoice(invoiceId);
    }

    const invoice = await this.getInvoiceById(params.invoiceId, params.companyId);
    return {
      anticipationId: result.anticipationId,
      anticipatedCount: uniqueTransactionIds.length,
      anticipatedTotal: result.anticipatedTotal.toString(),
      discountAmount: discountAmount.toString(),
      discountTransactionId: result.discountTransactionId,
      invoice
    };
  }

  static async payInvoice(params: {
    invoiceId: number;
    fromAccountId: number;
    amount?: number | string;
    paymentDate?: Date;
    notes?: string;
    companyId: number;
    userId: number;
  }) {
    const invoiceIdentity = await prisma.creditCardInvoice.findFirst({
      where: {
        id: params.invoiceId,
        account: {
          companyId: params.companyId
        }
      },
      select: {
        id: true,
        accountId: true
      }
    });

    if (!invoiceIdentity) {
      throw new Error('Fatura nao encontrada');
    }

    if (params.fromAccountId === invoiceIdentity.accountId) {
      throw new Error('Conta pagadora deve ser diferente do cartao de credito');
    }

    const paymentDate = params.paymentDate ?? new Date();
    const paidInvoiceId = await prisma.$transaction(async (tx) => {
      // Every credit-card expense locks the card account before linking an
      // invoice. Taking the same lock before calculating the payment amount
      // serializes payment with fixed/manual materialization without a new DB
      // object or migration.
      const accountIds = Array.from(new Set([
        params.fromAccountId,
        invoiceIdentity.accountId
      ])).sort((left, right) => left - right);

      for (const accountId of accountIds) {
        const lockedAccounts = await tx.$queryRaw<Array<{ id: number }>>`
          SELECT id
          FROM "FinancialAccount"
          WHERE id = ${accountId}
          FOR UPDATE
        `;

        if (lockedAccounts.length === 0) {
          throw new Error(`Account ID ${accountId} not found`);
        }
      }

      const lockedInvoices = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT id
        FROM "CreditCardInvoice"
        WHERE id = ${params.invoiceId}
        FOR UPDATE
      `;

      if (lockedInvoices.length === 0) {
        throw new Error('Fatura nao encontrada');
      }

      const invoice = await tx.creditCardInvoice.findFirst({
        where: {
          id: params.invoiceId,
          account: {
            companyId: params.companyId
          }
        },
        include: {
          account: {
            select: {
              id: true,
              name: true
            }
          },
          paymentTransaction: {
            select: {
              status: true
            }
          },
          payments: {
            select: {
              transactionId: true,
              paymentDate: true,
              transaction: {
                select: { status: true }
              }
            }
          }
        }
      });

      if (!invoice) {
        throw new Error('Fatura nao encontrada');
      }

      const invoiceIsPaid = invoice.status === CreditCardInvoiceStatus.PAID;

      if (invoiceIsPaid) {
        throw new Error('Fatura ja esta paga');
      }

      const activeReconciliation = await tx.creditCardReconciliationSession.findFirst({
        where: {
          accountId: invoice.accountId,
          referenceYear: invoice.referenceYear,
          referenceMonth: invoice.referenceMonth,
          activeMutationToken: { not: null },
          activeMutationAt: {
            gt: new Date(Date.now() - CREDIT_CARD_RECONCILIATION_MUTATION_TTL_MS)
          }
        },
        select: { id: true }
      });
      if (activeReconciliation) {
        throw new Error(
          'A conciliacao desta fatura esta em processamento. Aguarde a operacao terminar antes de pagar.'
        );
      }

      const totals = await calculateCreditCardInvoiceTotals(tx, invoice.id);
      const totalAmount = totals.totalAmount;
      const paymentAmount = params.amount === undefined
        ? totals.outstandingAmount
        : toDecimal(params.amount);

      if (paymentAmount.lte(0)) {
        throw new Error('Fatura sem saldo para pagamento');
      }

      const label = formatInvoiceLabel(invoice.referenceMonth, invoice.referenceYear);
      const createdPayment = await FinancialTransactionService.createCreditCardInvoicePaymentTx(
        tx,
        {
          description: `Pagamento fatura ${invoice.account.name} ${label}`,
          amount: paymentAmount.toString(),
          date: paymentDate,
          dueDate: paymentDate,
          effectiveDate: paymentDate,
          notes: params.notes || `Pagamento da fatura ${label}`,
          fromAccountId: params.fromAccountId,
          toAccountId: invoice.accountId,
          companyId: params.companyId,
          createdBy: params.userId
        }
      );

      await tx.creditCardInvoicePayment.create({
        data: {
          invoiceId: invoice.id,
          transactionId: createdPayment.id,
          amount: paymentAmount,
          paymentDate,
          notes: params.notes
        }
      });

      const completedPayments = [
        ...invoice.payments
          .filter((payment) => payment.transaction.status === TransactionStatus.COMPLETED)
          .map((payment) => ({
            transactionId: payment.transactionId,
            paymentDate: payment.paymentDate
          })),
        {
          transactionId: createdPayment.id,
          paymentDate
        }
      ];
      const settlementState = resolveInvoiceSettlementState({
        closingDate: invoice.closingDate,
        dueDate: invoice.dueDate,
        existingSettledAt: invoice.settledAt,
        outstandingAmount: totals.outstandingAmount.minus(paymentAmount),
        externalSettlementCount: totals.externalSettlementCount,
        completedPayments
      });

      await tx.creditCardInvoice.update({
        where: { id: invoice.id },
        data: {
          totalAmount,
          ...settlementState
        }
      });

      return invoice.id;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      timeout: 30000,
      maxWait: 10000
    });

    return this.getInvoiceById(paidInvoiceId, params.companyId);
  }

  static async reopenInvoice(params: {
    invoiceId: number;
    companyId: number;
  }) {
    const invoice = await this.getInvoiceById(params.invoiceId, params.companyId, false);

    if (!invoice) {
      throw new Error('Fatura nao encontrada');
    }

    if (invoice.status !== CreditCardInvoiceStatus.PAID) {
      throw new Error('Apenas faturas pagas podem ser reabertas');
    }

    if (invoice.settlementType !== CreditCardInvoiceSettlementType.TRANSFER) {
      throw new Error('Apenas faturas pagas por transferencia podem ser reabertas');
    }

    if (invoice.hasExternalSettlements) {
      throw new Error('Faturas com liquidacoes fora do sistema nao podem ser reabertas');
    }

    if (invoice.payments.length === 0) {
      throw new Error('Pagamentos vinculados nao encontrados');
    }

    for (const payment of invoice.payments) {
      await FinancialTransactionService.deleteTransaction(payment.transaction.id, {
        companyId: params.companyId
      });
    }

    const reopenedInvoice = await this.getInvoiceById(invoice.id, params.companyId);

    if (!reopenedInvoice) {
      throw new Error('Fatura nao encontrada apos a reabertura');
    }

    return reopenedInvoice;
  }
}
