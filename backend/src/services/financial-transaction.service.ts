import prisma from '../lib/prisma';
import { getDescriptionFrequencies } from './transaction-description-history.service';
import { FinancialTransaction, TransactionType, TransactionStatus, Prisma } from '@prisma/client';
import { logger } from '../utils/logger';
import {
  AccountType,
  CreditCardCreditKind,
  CreditCardInvoiceStatus,
  CreditCardInvoiceSettlementType,
  FinancialAccountPurpose,
  FinancialTransactionEntryKind,
  FinancialTransactionImportSourceType
} from '@prisma/client';
import { parseDecimal } from '../utils/money';
import cacheService from './cache.service';
import FixedTransactionService, { buildOccurrenceKeyValue } from './fixed-transaction.service';
import {
  addMonthsClamped,
  CreditCardInvoiceReference,
  resolveCreditCardInvoiceReference,
  resolveCreditCardInvoiceStatus,
  shiftCreditCardInvoiceReference
} from '../utils/credit-card';
import {
  buildOperationalTransactionWhere,
  type IgnoredTransactionState
} from '../utils/financial-transaction-query';
import { calculateCreditCardInvoiceTotals } from '../utils/credit-card-invoice-totals';
import { getCreditCardInvoiceSignedAmount } from '../utils/financial-transaction-amount';

import { randomUUID } from 'crypto';

type PurchaseScope = 'SINGLE' | 'FUTURE' | 'PURCHASE';
type TransactionExecutionOptions = {
  deferPostCommitEffects?: boolean;
};
type TransactionListDateField = 'dueDate' | 'date' | 'effectiveDate' | 'createdAt';
type CreditCardInvoiceReferenceInput = CreditCardInvoiceReference & {
  accountId: number;
  allowExternalSettlement?: boolean;
  allowPaidInvoiceSettlement?: boolean;
};
type CreditCardInvoiceSummaryDateField = Extract<TransactionListDateField, 'dueDate' | 'date'>;
type CreditCardInvoiceNavigation = {
  accountId: number;
  invoiceKey: string;
};

type CreditCardInvoiceSummaryRow = {
  id: number | null;
  description: string;
  amount: string;
  date: Date;
  dueDate: Date;
  effectiveDate: Date | null;
  type: TransactionType;
  status: TransactionStatus;
  notes: null;
  fromAccount: {
    id: number;
    name: string;
    type: string;
  };
  toAccount: null;
  category: null;
  tags: [];
  createdByUser: {
    id: number;
    name: string;
  };
  createdAt: Date;
  installmentNumber: null;
  totalInstallments: null;
  purchaseGroupId: null;
  creditCardInvoice: {
    id?: number;
    referenceYear: number;
    referenceMonth: number;
    dueDate: Date;
    status: string;
  };
  isVirtual: false;
  virtualKey?: undefined;
  fixedTemplateId: null;
  isFixed: false;
  isProjected: boolean;
  hasProjectedTransactions: boolean;
  isCreditCardInvoiceSummary: true;
  invoiceNavigation: CreditCardInvoiceNavigation;
  itemsSubtotal: string;
  fixedSubtotal: string;
};

type CreditCardProjectedInvoiceSummaryGroup = {
  account: {
    id: number;
    name: string;
    type: string;
  };
  referenceYear: number;
  referenceMonth: number;
  closingDate: Date;
  dueDate: Date;
  invoiceStatus: CreditCardInvoiceStatus;
  fixedSubtotal: Prisma.Decimal;
  hasProjectedTransactions: boolean;
};

type TransactionListSummary = {
  incomeTotal: string;
  expenseTotal: string;
};

type CreditCardPurchaseInstallmentItem = {
  id: number;
  installmentNumber: number;
  totalInstallments: number;
  amount: string;
  dueDate: Date | null;
  scheduledDate: Date | null;
  status: TransactionStatus;
  creditCardInvoice: {
    id?: number;
    referenceYear: number;
    referenceMonth: number;
    dueDate: Date | null;
    status: string;
  } | null;
};

type CreditCardPurchaseListItem = {
  groupKey: string;
  isIndividualInstallment: boolean;
  purchaseGroupId: string | null;
  representativeTransactionId: number;
  description: string;
  notes: string;
  purchaseDate: Date;
  installmentAmount: string;
  totalAmount: string;
  installmentCount: number;
  card: {
    id: number;
    name: string;
  };
  category: {
    id: number;
    name: string;
    color: string;
    icon?: string | null;
  } | null;
  installments: CreditCardPurchaseInstallmentItem[];
};

type CreditCardPurchaseBaseTransaction = {
  id: number;
  importSourceType: FinancialTransactionImportSourceType | null;
  purchaseGroupId: string | null;
  description: string;
  notes: string | null;
  date: Date;
  amount: Prisma.Decimal;
  installmentNumber: number | null;
  totalInstallments: number | null;
  dueDate: Date | null;
  scheduledDate: Date | null;
  status: TransactionStatus;
  fromAccount: {
    id: number;
    name: string;
  };
  category: {
    id: number;
    name: string;
    color: string;
    icon: string | null;
  } | null;
  creditCardInvoice: {
    id: number;
    referenceYear: number;
    referenceMonth: number;
    dueDate: Date | null;
    status: string;
  } | null;
};

type InstallmentPlanListItem = {
  id: string;
  description: string;
  purchaseDate: Date;
  firstDueDate: Date;
  totalAmount: string;
  installmentCount: number;
  paidInstallmentCount: number;
  pendingInstallmentCount: number;
  canceledInstallmentCount: number;
  paidAmount: string;
  remainingAmount: string;
  nextDueDate: Date | null;
  lastDueDate: Date | null;
  status: 'IN_PROGRESS' | 'OVERDUE' | 'COMPLETED' | 'CANCELED';
  account: {
    id: number;
    name: string;
  } | null;
  category: {
    id: number;
    name: string;
    color: string;
    icon: string | null;
  } | null;
  installments: Array<{
    id: number;
    installmentNumber: number;
    totalInstallments: number;
    amount: string;
    dueDate: Date | null;
    effectiveDate: Date | null;
    status: TransactionStatus;
    archivedAt: Date | null;
  }>;
};

// ============================================
// CRITICAL: FINANCIAL DATA INTEGRITY CLASS
// ============================================

export default class FinancialTransactionService {
  private static normalizeTagNames(tags?: string[]): string[] {
    if (!Array.isArray(tags)) {
      return [];
    }

    const seen = new Set<string>();
    const normalizedTags: string[] = [];

    for (const tag of tags) {
      const normalizedTag = tag.trim();
      const key = normalizedTag.toLocaleLowerCase('pt-BR');

      if (!normalizedTag || seen.has(key)) {
        continue;
      }

      seen.add(key);
      normalizedTags.push(normalizedTag);
    }

    return normalizedTags;
  }

  /**
   * Cria transaÃ§Ãµes financeiras considerando repetiÃ§Ãµes
   */
  static async createTransaction(data: {
    description: string;
    amount: number | string;
    date: Date;
    dueDate?: Date | null;
    effectiveDate?: Date | null;
    type: TransactionType;
    status?: TransactionStatus;
    notes?: string;
    importSourceType?: FinancialTransactionImportSourceType | null;
    importSourceDescription?: string | null;
    fromAccountId?: number | null;
    toAccountId?: number | null;
    categoryId?: number | null;
    entryKind?: FinancialTransactionEntryKind;
    companyId: number;
    createdBy: number;
    tags?: string[];
    repeatTimes?: number;
    installmentCount?: number;
    recurringTransactionId?: number | null;
    occurrenceKey?: string | null;
    allowMissingAccount?: boolean;
    creditCardInvoiceReference?: CreditCardInvoiceReferenceInput | null;
    creditCardInvoiceAnchorInstallmentNumber?: number | null;
    creditCardCreditKind?: CreditCardCreditKind | null;
    refundOfTransactionId?: number | null;
  }, existingTx?: Prisma.TransactionClient, options?: TransactionExecutionOptions): Promise<FinancialTransaction | FinancialTransaction[]> {
    const installmentCount = data.installmentCount && data.installmentCount > 0
      ? data.installmentCount
      : 1;

    if ((data.repeatTimes && data.repeatTimes > 0) && installmentCount > 1) {
      throw new Error('Não é possível usar repetição e parcelamento ao mesmo tempo');
    }

    const fromAccount = data.fromAccountId
      ? await (existingTx ?? prisma).financialAccount.findUnique({
          where: { id: data.fromAccountId }
        })
      : null;

    const isCreditCardPurchase =
      data.type === TransactionType.EXPENSE &&
      fromAccount?.type === AccountType.CREDIT_CARD;

    if (installmentCount > 1 && data.type !== TransactionType.EXPENSE) {
      throw new Error('Parcelamento está disponível apenas para despesas');
    }

    if (isCreditCardPurchase) {
      if (!fromAccount) {
        throw new Error('Conta de origem nao encontrada');
      }

      if (fromAccount.companyId !== data.companyId) {
        throw new Error('Conta de origem nao pertence a empresa informada');
      }

      if (!fromAccount.statementClosingDay || !fromAccount.statementDueDay) {
        throw new Error('Cartão de crédito sem fechamento e vencimento configurados');
      }

      return this.createCreditCardExpenseInstallments(
        data,
        fromAccount,
        installmentCount,
        existingTx,
        options
      );
    }

    if (installmentCount > 1) {
      if (data.status === TransactionStatus.CANCELED) {
        throw new Error('Uma compra parcelada não pode ser criada já cancelada');
      }

      return this.createNonCardExpenseInstallments(
        data,
        installmentCount,
        existingTx,
        options
      );
    }

    const repeatTimes = data.repeatTimes && data.repeatTimes > 0 ? data.repeatTimes : 1;
    const baseData = { ...data } as any;
    const baseDescription = data.description;
    const baseDate = baseData.date;
    const baseDueDate = baseData.dueDate || null;
    const baseEffectiveDate = baseData.effectiveDate || null;
    delete baseData.repeatTimes;
    delete baseData.installmentCount;
    delete baseData.creditCardInvoiceReference;
    delete baseData.creditCardInvoiceAnchorInstallmentNumber;

    const transactions: FinancialTransaction[] = [];

    for (let i = 0; i < repeatTimes; i++) {
      const currentStatus = i === 0 ? data.status : TransactionStatus.PENDING;

      baseData.description = baseDescription;
      baseData.status = currentStatus;
      baseData.date = this.addMonths(baseDate, i);
      baseData.dueDate = baseDueDate ? this.addMonths(baseDueDate, i) : null;
      baseData.effectiveDate =
        i === 0 && currentStatus !== TransactionStatus.PENDING
          ? baseEffectiveDate
          : null;
      baseData.installmentNumber = i + 1;
      baseData.totalInstallments = repeatTimes;

      const tx = await this.createSingleTransaction({ ...baseData }, existingTx, options);
      transactions.push(tx);
    }

    return repeatTimes === 1 ? transactions[0] : transactions;
  }

  static async createCreditCardCredit(
    data: {
      description: string;
      amount: number | string;
      date: Date;
      creditKind: CreditCardCreditKind;
      refundOfTransactionId?: number | null;
      categoryId?: number | null;
      notes?: string;
      importSourceType?: FinancialTransactionImportSourceType | null;
      importSourceDescription?: string | null;
      accountId: number;
      invoiceReference: CreditCardInvoiceReference;
      companyId: number;
      createdBy: number;
    },
    existingTx?: Prisma.TransactionClient,
    options?: TransactionExecutionOptions
  ): Promise<FinancialTransaction> {
    const execute = async (tx: Prisma.TransactionClient) => {
      const amount = parseDecimal(data.amount);
      if (amount.lte(0)) {
        throw new Error('O valor do credito deve ser positivo');
      }

      const card = await tx.financialAccount.findFirst({
        where: {
          id: data.accountId,
          companyId: data.companyId,
          type: AccountType.CREDIT_CARD,
          isActive: true
        },
        select: { id: true }
      });
      if (!card) {
        throw new Error('Cartao de credito ativo nao encontrado');
      }

      if (data.creditKind === CreditCardCreditKind.REFUND) {
        if (!data.refundOfTransactionId) {
          throw new Error('Selecione a compra original do estorno');
        }

        const original = await tx.financialTransaction.findFirst({
          where: {
            id: data.refundOfTransactionId,
            companyId: data.companyId,
            fromAccountId: data.accountId,
            type: TransactionType.EXPENSE,
            status: { not: TransactionStatus.CANCELED },
            archivedAt: null,
            isExternalCreditCardSettlement: false
          },
          select: {
            amount: true,
            refundCredits: {
              where: {
                creditCardCreditKind: CreditCardCreditKind.REFUND,
                status: TransactionStatus.COMPLETED,
                archivedAt: null
              },
              select: { amount: true }
            }
          }
        });
        if (!original) {
          throw new Error('Compra original nao encontrada neste cartao');
        }

        const refundedAmount = original.refundCredits.reduce(
          (sum, refund) => sum.plus(refund.amount),
          new Prisma.Decimal(0)
        );
        const remainingAmount = original.amount.minus(refundedAmount);
        if (amount.gt(remainingAmount)) {
          throw new Error(
            `O estorno excede o saldo restante da compra (${remainingAmount.toFixed(2)})`
          );
        }
      } else if (data.refundOfTransactionId) {
        throw new Error('Somente estornos podem ser vinculados a uma compra');
      }

      const created = await this.createSingleTransaction({
        description: data.description,
        amount: amount.toString(),
        date: data.date,
        dueDate: data.date,
        effectiveDate: data.date,
        type: TransactionType.INCOME,
        status: TransactionStatus.COMPLETED,
        notes: data.notes,
        importSourceType: data.importSourceType ?? null,
        importSourceDescription: data.importSourceDescription ?? null,
        toAccountId: data.accountId,
        categoryId: data.categoryId ?? null,
        companyId: data.companyId,
        createdBy: data.createdBy,
        creditCardInvoiceReference: {
          ...data.invoiceReference,
          accountId: data.accountId,
          allowExternalSettlement: false,
          allowPaidInvoiceSettlement: false
        },
        creditCardCreditKind: data.creditKind,
        refundOfTransactionId: data.refundOfTransactionId ?? null
      }, tx, options);

      return created;
    };

    if (existingTx) {
      return execute(existingTx);
    }

    return prisma.$transaction(execute, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000,
      maxWait: 10000
    });
  }

  private static async validateCategoryAssignmentTx(
    tx: Prisma.TransactionClient,
    params: {
      companyId: number;
      transactionType: TransactionType;
      categoryId?: number | null;
    }
  ): Promise<void> {
    if (!params.categoryId) {
      return;
    }

    const category = await tx.financialCategory.findFirst({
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
      throw new Error('Categoria financeira incompativel com o tipo da transacao');
    }
  }

  private static addMonths(date: Date, months: number): Date {
    const d = new Date(date);
    d.setMonth(d.getMonth() + months);
    return d;
  }

  private static async createNonCardExpenseInstallments(
    data: {
      description: string;
      amount: number | string;
      date: Date;
      dueDate?: Date | null;
      effectiveDate?: Date | null;
      type: TransactionType;
      status?: TransactionStatus;
      notes?: string;
      importSourceType?: FinancialTransactionImportSourceType | null;
      importSourceDescription?: string | null;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
      entryKind?: FinancialTransactionEntryKind;
      companyId: number;
      createdBy: number;
      tags?: string[];
      recurringTransactionId?: number | null;
      occurrenceKey?: string | null;
      allowMissingAccount?: boolean;
    },
    installmentCount: number,
    existingTx?: Prisma.TransactionClient,
    options?: TransactionExecutionOptions
  ): Promise<FinancialTransaction[]> {
    const totalAmount = parseDecimal(data.amount);
    const totalCents = totalAmount.mul(100).toDecimalPlaces(0).toNumber();

    if (!Number.isSafeInteger(totalCents) || totalCents < installmentCount) {
      throw new Error('Valor total deve permitir parcelas de pelo menos R$ 0,01');
    }

    const baseInstallmentCents = Math.floor(totalCents / installmentCount);
    const lastInstallmentCents =
      totalCents - baseInstallmentCents * (installmentCount - 1);
    const firstDueDate = new Date(data.dueDate || data.date);
    const installmentPlanId = randomUUID();

    const execute = async (tx: Prisma.TransactionClient) => {
      await tx.installmentPlan.create({
        data: {
          id: installmentPlanId,
          description: data.description,
          totalAmount,
          installmentCount,
          purchaseDate: data.date,
          firstDueDate,
          company: { connect: { id: data.companyId } },
          createdByUser: { connect: { id: data.createdBy } }
        }
      });

      const transactions: FinancialTransaction[] = [];

      for (let index = 0; index < installmentCount; index += 1) {
        const occurrenceDate = addMonthsClamped(firstDueDate, index);
        const currentStatus = index === 0
          ? data.status ?? TransactionStatus.PENDING
          : TransactionStatus.PENDING;
        const installmentCents = index === installmentCount - 1
          ? lastInstallmentCents
          : baseInstallmentCents;

        const transaction = await this.createSingleTransaction(
          {
            ...data,
            amount: new Prisma.Decimal(installmentCents).div(100).toFixed(2),
            date: occurrenceDate,
            dueDate: occurrenceDate,
            effectiveDate:
              index === 0 && currentStatus === TransactionStatus.COMPLETED
                ? data.effectiveDate ?? data.date
                : null,
            status: currentStatus,
            installmentNumber: index + 1,
            totalInstallments: installmentCount,
            installmentPlanId,
            scheduledDate: occurrenceDate,
            occurrenceKey: null
          },
          tx,
          { ...options, deferPostCommitEffects: true }
        );

        transactions.push(transaction);
      }

      return transactions;
    };

    if (existingTx) {
      return execute(existingTx);
    }

    const transactions = await prisma.$transaction(execute, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000,
      maxWait: 10000
    });

    if (!options?.deferPostCommitEffects) {
      await this.invalidateFinancialCaches(
        data.companyId,
        [data.fromAccountId, data.toAccountId].filter(
          (accountId): accountId is number => typeof accountId === 'number'
        )
      );
    }

    return transactions;
  }

  private static async createCreditCardExpenseInstallments(
    data: {
      description: string;
      amount: number | string;
      date: Date;
      dueDate?: Date | null;
      effectiveDate?: Date | null;
      type: TransactionType;
      status?: TransactionStatus;
      notes?: string;
      importSourceType?: FinancialTransactionImportSourceType | null;
      importSourceDescription?: string | null;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
      entryKind?: FinancialTransactionEntryKind;
      companyId: number;
      createdBy: number;
      tags?: string[];
      recurringTransactionId?: number | null;
      occurrenceKey?: string | null;
      allowMissingAccount?: boolean;
      creditCardInvoiceReference?: CreditCardInvoiceReferenceInput | null;
      creditCardInvoiceAnchorInstallmentNumber?: number | null;
    },
    cardAccount: {
      id: number;
      statementClosingDay: number | null;
      statementDueDay: number | null;
    },
    installmentCount: number,
    existingTx?: Prisma.TransactionClient,
    options?: TransactionExecutionOptions
  ): Promise<FinancialTransaction | FinancialTransaction[]> {
    const purchaseGroupId = randomUUID();
    const purchaseDate = new Date(data.date);
    const explicitInvoiceReference = data.creditCardInvoiceReference ?? null;
    const isImportedCreditCardPurchase = Boolean(data.importSourceType);
    const anchorInstallmentNumber = Math.min(
      Math.max(data.creditCardInvoiceAnchorInstallmentNumber ?? 1, 1),
      installmentCount
    );
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const transactions: FinancialTransaction[] = [];

    // Open Finance reports each installment separately. Confirm only the selected bill's installment.
    const currentOnly = data.importSourceType === 'OPEN_FINANCE';
    for (let i = currentOnly ? anchorInstallmentNumber - 1 : 0;
      i < (currentOnly ? anchorInstallmentNumber : installmentCount); i++) {
      const scheduledDate = addMonthsClamped(purchaseDate, i);
      const invoiceReference = explicitInvoiceReference
        ? shiftCreditCardInvoiceReference(
            explicitInvoiceReference,
            i + 1 - anchorInstallmentNumber
          )
        : resolveCreditCardInvoiceReference(
            scheduledDate,
            cardAccount.statementClosingDay as number,
            cardAccount.statementDueDay as number
          );
      const {
        creditCardInvoiceReference: _ignoredInvoiceReference,
        creditCardInvoiceAnchorInstallmentNumber: _ignoredAnchorInstallmentNumber,
        ...transactionData
      } = data;
      const invoiceClosingDate = new Date(invoiceReference.closingDate);
      invoiceClosingDate.setHours(0, 0, 0, 0);
      const invoiceClosed = invoiceClosingDate.getTime() <= today.getTime();

      if (!isImportedCreditCardPurchase && invoiceClosed && !explicitInvoiceReference) {
        throw new Error(
          'A data informada direciona esta compra para uma fatura ja fechada. Escolha a fatura aberta atual ou altere a data da compra.'
        );
      }

      const transaction = await this.createSingleTransaction({
        ...transactionData,
        date: purchaseDate,
        dueDate: invoiceReference.dueDate,
        effectiveDate: purchaseDate,
        status: TransactionStatus.COMPLETED,
        installmentNumber: i + 1,
        totalInstallments: installmentCount,
        purchaseGroupId,
        scheduledDate,
        recurringTransactionId: data.recurringTransactionId ?? null,
        occurrenceKey: data.occurrenceKey ?? null,
        allowMissingAccount: data.allowMissingAccount ?? false,
        creditCardInvoiceReference: {
          ...invoiceReference,
          accountId: cardAccount.id,
          allowExternalSettlement:
            explicitInvoiceReference?.allowExternalSettlement ??
            (
              isImportedCreditCardPurchase &&
              invoiceReference.dueDate.getTime() < today.getTime()
            ),
          allowPaidInvoiceSettlement:
            explicitInvoiceReference?.allowPaidInvoiceSettlement ?? isImportedCreditCardPurchase
        }
      }, existingTx, options);

      transactions.push(transaction);
    }

    return installmentCount === 1 ? transactions[0] : transactions;
  }

  /**
   * CRITICAL: Creates financial transaction with ACID guarantees
   * Netflix-level reliability for financial operations
   */
  private static async createSingleTransaction(data: {
    description: string;
    amount: number | string;
    date: Date;
    dueDate?: Date | null;
    effectiveDate?: Date | null;
    type: TransactionType;
    status?: TransactionStatus;
    notes?: string;
    importSourceType?: FinancialTransactionImportSourceType | null;
    importSourceDescription?: string | null;
    fromAccountId?: number | null;
    toAccountId?: number | null;
    categoryId?: number | null;
    entryKind?: FinancialTransactionEntryKind;
    companyId: number;
    createdBy: number;
    tags?: string[];
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    purchaseGroupId?: string | null;
    installmentPlanId?: string | null;
    scheduledDate?: Date | null;
    recurringTransactionId?: number | null;
    occurrenceKey?: string | null;
    allowMissingAccount?: boolean;
    creditCardInvoiceReference?: CreditCardInvoiceReferenceInput | null;
    creditCardCreditKind?: CreditCardCreditKind | null;
    refundOfTransactionId?: number | null;
  }, existingTx?: Prisma.TransactionClient, options?: TransactionExecutionOptions): Promise<FinancialTransaction> {

    const startTime = Date.now();
    const transactionId = `txn_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    logger.info('Financial transaction creation started', {
      transactionId,
      type: data.type,
      amount: data.amount,
      fromAccountId: data.fromAccountId,
      toAccountId: data.toAccountId,
      companyId: data.companyId
    });

    // âœ… CRITICAL: Input validation BEFORE any DB operation
    this.validateTransactionData(
      data.type,
      data.fromAccountId,
      data.toAccountId,
      data.allowMissingAccount ?? false
    );
    const parsedAmount = parseDecimal(data.amount);

    if (parsedAmount.lte(0)) {
      throw new Error('Transaction amount must be positive');
    }

    if (existingTx) {
      return this.executeTransactionWithFullLocking(
        data,
        parsedAmount,
        transactionId,
        startTime,
        existingTx,
        options
      );
    }

    // âœ… CRITICAL: Maximum 3 retry attempts for deadlocks
    const maxRetries = 3;
    let retryCount = 0;

    while (retryCount < maxRetries) {
      try {
        return await this.executeTransactionWithFullLocking(
          data,
          parsedAmount,
          transactionId,
          startTime
        );
      } catch (error: any) {
        // âœ… CRITICAL: Retry only on deadlock/serialization failures
        if ((error.code === 'P2034' || error.message.includes('deadlock') || error.message.includes('serialization')) && retryCount < maxRetries - 1) {
          retryCount++;
          const backoffMs = Math.min(100 * Math.pow(2, retryCount), 1000); // Exponential backoff

          logger.warn('Transaction deadlock detected, retrying', {
            transactionId,
            retryCount,
            backoffMs,
            error: error.message
          });

          await new Promise<void>((resolve) => {
            setTimeout(resolve, backoffMs);
          });
          continue;
        }

        // âœ… CRITICAL: Log all financial transaction failures
        logger.error('CRITICAL: Financial transaction failed', {
          transactionId,
          error: error.message,
          stack: error.stack,
          retryCount,
          data: { ...data, amount: parsedAmount.toString() }
        });

        throw error;
      }
    }

    throw new Error('Transaction failed after maximum retries');
  }

  /**
   * CRITICAL: Execute transaction with SERIALIZABLE isolation and full locking
   * @private
   */
  private static async executeTransactionWithFullLocking(
    data: any,
    parsedAmount: any,
    transactionId: string,
    startTime: number,
    existingTx?: Prisma.TransactionClient,
    options?: TransactionExecutionOptions
  ): Promise<FinancialTransaction> {
    
    const execute = async (tx: Prisma.TransactionClient) => {
      
      // âœ… CRITICAL: Acquire locks in DETERMINISTIC ORDER to prevent deadlocks
      const accountsToLock = [];
      if (data.fromAccountId) accountsToLock.push(data.fromAccountId);
      if (data.toAccountId && data.toAccountId !== data.fromAccountId) {
        accountsToLock.push(data.toAccountId);
      }
      
      // Sort to ensure consistent locking order
      accountsToLock.sort((a, b) => a - b);
      
      const lockedAccounts: any[] = [];
      
      // âœ… CRITICAL: Acquire ALL locks BEFORE any business logic
      for (const accountId of accountsToLock) {
        try {
          const result = await tx.$queryRaw`
            SELECT id, name, balance, type, "isActive", "companyId", "allowNegativeBalance"
            FROM "FinancialAccount"
            WHERE id = ${accountId}
            FOR UPDATE NOWAIT
          `;
          
          if (!result || (result as any[]).length === 0) {
            throw new Error(`Account ID ${accountId} not found`);
          }
          
          const account = (result as any[])[0];
          
          // âœ… CRITICAL: Verify account belongs to company
          if (account.companyId !== data.companyId) {
            throw new Error(`Account ${accountId} does not belong to company ${data.companyId}`);
          }
          
          // âœ… CRITICAL: Verify account is active
          if (!account.isActive) {
            throw new Error(`Account ${accountId} is inactive`);
          }
          
          lockedAccounts.push(account);
          
        } catch (error: any) {
          if (error.message.includes('could not obtain lock')) {
            throw new Error('Another transaction is using one of these accounts. Please try again.');
          }
          throw error;
        }
      }
      
      // âœ… CRITICAL: Business logic validation AFTER locks acquired
      if (data.status === 'COMPLETED') {
        await this.validateBusinessRules(data, parsedAmount, lockedAccounts);
      }

      await this.validateCategoryAssignmentTx(tx, {
        companyId: data.companyId,
        transactionType: data.type,
        categoryId: data.categoryId
      });

      let creditCardInvoiceId: number | null = null;
      let isExternalCreditCardSettlement = false;
      if (data.creditCardInvoiceReference) {
        const ensuredInvoice = await this.ensureCreditCardInvoiceTx(
          tx,
          data.creditCardInvoiceReference
        );
        creditCardInvoiceId = ensuredInvoice.invoiceId;
        isExternalCreditCardSettlement = ensuredInvoice.isExternalSettlement;
      }

      // âœ… CRITICAL: Create transaction record FIRST (for audit trail)
      const normalizedTags = FinancialTransactionService.normalizeTagNames(data.tags);
      const transaction = await tx.financialTransaction.create({
        data: {
          description: data.description,
          amount: parsedAmount,
          date: data.date,
          dueDate: data.dueDate || null,
          effectiveDate: data.effectiveDate || null,
          type: data.type,
          entryKind: data.entryKind ?? FinancialTransactionEntryKind.NORMAL,
          status: data.status || 'PENDING',
          notes: data.notes,
          importSourceType: data.importSourceType ?? null,
          importSourceDescription: data.importSourceDescription ?? null,
          installmentNumber: data.installmentNumber ?? null,
          totalInstallments: data.totalInstallments ?? null,
          purchaseGroupId: data.purchaseGroupId ?? null,
          installmentPlan: data.installmentPlanId
            ? { connect: { id: data.installmentPlanId } }
            : undefined,
          scheduledDate: data.scheduledDate ?? null,
          fromAccount: data.fromAccountId ? { connect: { id: data.fromAccountId } } : undefined,
          toAccount: data.toAccountId ? { connect: { id: data.toAccountId } } : undefined,
          category: data.categoryId ? { connect: { id: data.categoryId } } : undefined,
          recurringTransaction: data.recurringTransactionId
            ? { connect: { id: data.recurringTransactionId } }
            : undefined,
          occurrenceKey: data.occurrenceKey ?? null,
          creditCardInvoice: creditCardInvoiceId
            ? { connect: { id: creditCardInvoiceId } }
            : undefined,
          creditCardCreditKind: data.creditCardCreditKind ?? null,
          refundOfTransaction: data.refundOfTransactionId
            ? { connect: { id: data.refundOfTransactionId } }
            : undefined,
          isExternalCreditCardSettlement,
          company: { connect: { id: data.companyId } },
          createdByUser: { connect: { id: data.createdBy } },
          tags: normalizedTags.length > 0 ? {
            connectOrCreate: normalizedTags.map((tagName: string) => ({
              where: { name_companyId: { name: tagName, companyId: data.companyId } },
              create: { name: tagName, company: { connect: { id: data.companyId } } }
            }))
          } : undefined
        }
      });
      
      // âœ… CRITICAL: Update account balances ATOMICALLY
      if (data.status === 'COMPLETED' && !isExternalCreditCardSettlement) {
        await this.updateAccountBalancesAtomic(tx, {
          transactionId: transaction.id,
          type: data.type,
          amount: parsedAmount,
          fromAccountId: data.fromAccountId,
          toAccountId: data.toAccountId
        });
        
        // âœ… CRITICAL: Verify balance integrity AFTER update
        await this.verifyBalanceIntegrity(tx, accountsToLock);
      }

      if (creditCardInvoiceId) {
        await this.syncCreditCardInvoiceTx(tx, creditCardInvoiceId);
      }
      
      if (!options?.deferPostCommitEffects) {
        // For ordinary and pre-existing external-transaction callers, retain
        // the historical behavior. Session reconciliation explicitly defers
        // these non-transactional effects until its outer COMMIT succeeds.
        logger.info('Financial transaction completed successfully', {
          transactionId,
          dbTransactionId: transaction.id,
          type: data.type,
          amount: parsedAmount.toString(),
          duration: Date.now() - startTime,
          accountsAffected: accountsToLock.length
        });

        await this.invalidateFinancialCaches(data.companyId, accountsToLock);
      }
      
      return transaction;
      
    };
    if (existingTx) return execute(existingTx);
    return prisma.$transaction(execute, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000, // 30 seconds timeout
      maxWait: 10000   // 10 seconds max wait for transaction slot
    });
  }

  static async publishDeferredCommitEffects(params: {
    companyId: number;
    accountIds: number[];
    transactionIds: number[];
    operation: string;
  }): Promise<void> {
    if (params.transactionIds.length === 0) {
      return;
    }

    const accountIds = Array.from(new Set(params.accountIds));
    logger.info('Financial transactions committed after external transaction', {
      operation: params.operation,
      companyId: params.companyId,
      accountIds,
      transactionIds: params.transactionIds
    });

    try {
      await this.invalidateFinancialCaches(params.companyId, accountIds);
    } catch (error: any) {
      // The database COMMIT already succeeded. Cache invalidation is best
      // effort and must not turn a durable success into an apparent failure.
      logger.warn('Failed to invalidate financial caches after committed transaction', {
        operation: params.operation,
        companyId: params.companyId,
        accountIds,
        error: error?.message || String(error)
      });
    }
  }

  /** Reuse financial validation and balances inside the reconciliation's atomic commit. */
  static async createForBankReconciliationTx(
    tx: Prisma.TransactionClient,
    data: {
      description: string; amount: string; date: Date; effectiveDate: Date;
      type: TransactionType; fromAccountId?: number | null; toAccountId?: number | null;
      categoryId?: number | null; companyId: number; createdBy: number;
    }
  ): Promise<FinancialTransaction> {
    this.validateTransactionData(data.type, data.fromAccountId, data.toAccountId, false);
    const amount = parseDecimal(data.amount);
    if (amount.lte(0)) throw new Error('O valor deve ser positivo.');
    return this.executeTransactionWithFullLocking(
      { ...data, status: TransactionStatus.COMPLETED }, amount, `bank_${randomUUID()}`, Date.now(), tx
    );
  }

  /**
   * Creates the transfer that settles a credit-card invoice inside the
   * invoice service transaction. Keeping the transfer and the PAID marker in
   * the same transaction prevents a committed payment without a paid invoice.
   */
  static async createCreditCardInvoicePaymentTx(
    tx: Prisma.TransactionClient,
    data: {
      description: string;
      amount: number | string;
      date: Date;
      dueDate: Date;
      effectiveDate: Date;
      notes?: string;
      fromAccountId: number;
      toAccountId: number;
      companyId: number;
      createdBy: number;
    }
  ): Promise<FinancialTransaction> {
    this.validateTransactionData(
      TransactionType.TRANSFER,
      data.fromAccountId,
      data.toAccountId,
      false
    );
    const amount = parseDecimal(data.amount);

    if (amount.lte(0)) {
      throw new Error('O valor do pagamento deve ser positivo');
    }

    return this.executeTransactionWithFullLocking(
      {
        ...data,
        type: TransactionType.TRANSFER,
        status: TransactionStatus.COMPLETED
      },
      amount,
      `invoice_payment_${randomUUID()}`,
      Date.now(),
      tx
    );
  }

  static async settleForBankReconciliationTx(
    tx: Prisma.TransactionClient, original: FinancialTransaction, effectiveDate: Date, companyId: number
  ): Promise<FinancialTransaction> {
    if (original.status !== TransactionStatus.PENDING) throw new Error('O lançamento já foi liquidado. Atualize a conciliação.');
    const updated = await this.updateSingleTransactionRecordTx(tx, original, {
      status: TransactionStatus.COMPLETED, effectiveDate
    }, companyId);
    await this.invalidateFinancialCaches(companyId, [original.fromAccountId, original.toAccountId].filter((id): id is number => id !== null));
    return updated;
  }

  /**
   * CRITICAL: Validate business rules with locked accounts
   * @private
   */
  private static async validateBusinessRules(
    data: any,
    amount: any,
    lockedAccounts: any[]
  ): Promise<void> {
    
    if (data.type === 'EXPENSE' && data.fromAccountId) {
      const fromAccount = lockedAccounts.find(acc => acc.id === data.fromAccountId);
      if (!fromAccount) {
        throw new Error('Source account not found in locked accounts');
      }
      
      const currentBalance = parseDecimal(fromAccount.balance);
      const transactionAmount = parseDecimal(amount);
      
      // âœ… VERIFICAR SE PERMITE SALDO NEGATIVO
      if (!fromAccount.allowNegativeBalance) {
        // âœ… VALIDAÃ‡ÃƒO TRADICIONAL - nÃ£o permite negativo
        if (currentBalance.lt(transactionAmount)) {
          throw new Error(
            `Insufficient balance. Available: ${currentBalance.toFixed(2)}, Required: ${transactionAmount.toFixed(2)}`
          );
        }
      } else {
        // âœ… PERMITE NEGATIVO - mas ainda logamos para auditoria
        const newBalance = currentBalance.minus(transactionAmount);
        if (newBalance.lt(0)) {
          logger.warn('Transaction creating negative balance', {
            accountId: fromAccount.id,
            accountName: fromAccount.name,
            currentBalance: currentBalance.toFixed(2),
            transactionAmount: transactionAmount.toFixed(2),
            newBalance: newBalance.toFixed(2),
            allowNegativeBalance: fromAccount.allowNegativeBalance
          });
        }
      }
    }
    
    if (data.type === 'TRANSFER') {
      const fromAccount = lockedAccounts.find(acc => acc.id === data.fromAccountId);
      if (!fromAccount) {
        throw new Error('Source account not found for transfer');
      }
      
      const currentBalance = parseDecimal(fromAccount.balance);
      const transferAmount = parseDecimal(amount);
      
      // âœ… VERIFICAR SE PERMITE SALDO NEGATIVO PARA TRANSFERÃŠNCIAS
      if (!fromAccount.allowNegativeBalance) {
        if (currentBalance.lt(transferAmount)) {
          throw new Error(
            `Insufficient balance for transfer. Available: ${currentBalance.toFixed(2)}, Required: ${transferAmount.toFixed(2)}`
          );
        }
      } else {
        // âœ… PERMITE NEGATIVO - mas ainda logamos para auditoria
        const newBalance = currentBalance.minus(transferAmount);
        if (newBalance.lt(0)) {
          logger.warn('Transfer creating negative balance', {
            accountId: fromAccount.id,
            accountName: fromAccount.name,
            currentBalance: currentBalance.toFixed(2),
            transferAmount: transferAmount.toFixed(2),
            newBalance: newBalance.toFixed(2),
            allowNegativeBalance: fromAccount.allowNegativeBalance
          });
        }
      }
    }
  }

  /**
   * CRITICAL: Update account balances atomically
   * @private
   */
  private static async updateAccountBalancesAtomic(
    tx: Prisma.TransactionClient,
    data: {
      transactionId: number;
      type: TransactionType;
      amount: any;
      fromAccountId: number | null;
      toAccountId: number | null;
    }
  ): Promise<void> {
    
    const { type, amount, fromAccountId, toAccountId } = data;
    const amountDecimal = parseDecimal(amount);

    if (type === 'INCOME' && toAccountId) {
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance + ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${toAccountId}
      `;
    } 
    else if (type === 'EXPENSE' && fromAccountId) {
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance - ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${fromAccountId}
      `;
    } 
    else if (type === 'TRANSFER' && fromAccountId && toAccountId) {
      // âœ… CRITICAL: BOTH updates in same atomic operation
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance - ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${fromAccountId}
      `;
      
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance + ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${toAccountId}
      `;
    }
  }

  /**
   * CRITICAL: Verify balance integrity after operations
   * @private
   */
  private static async verifyBalanceIntegrity(
    tx: Prisma.TransactionClient,
    accountIds: number[]
  ): Promise<void> {
    
    for (const accountId of accountIds) {
      const result = await tx.$queryRaw`
        SELECT balance, "allowNegativeBalance", type, name 
        FROM "FinancialAccount" 
        WHERE id = ${accountId}
      ` as any[];
      
      if (!result || result.length === 0) {
        throw new Error(`Balance verification failed: Account ${accountId} not found`);
      }
      
      const account = result[0];
      const balance = parseDecimal(account.balance);
      
      // âœ… SÃ“ VERIFICAR NEGATIVOS SE A CONTA NÃƒO PERMITE
      if (!account.allowNegativeBalance && balance.lt(0)) {
        throw new Error(
          `CRITICAL: Account ${accountId} (${account.name}) has negative balance: ${balance.toFixed(2)} but allowNegativeBalance is false`
        );
      }
      
      // âœ… LOG PARA AUDITORIA DE SALDOS NEGATIVOS PERMITIDOS
      if (account.allowNegativeBalance && balance.lt(0)) {
        logger.info('Account with authorized negative balance', {
          accountId,
          accountName: account.name,
          accountType: account.type,
          balance: balance.toFixed(2),
          allowNegativeBalance: account.allowNegativeBalance
        });
      }
    }
  }

  private static isCreditCardInvoicePaid(invoice?: {
    status: CreditCardInvoiceStatus;
  } | null): boolean {
    if (!invoice) {
      return false;
    }

    return invoice.status === CreditCardInvoiceStatus.PAID;
  }

  private static async ensureCreditCardInvoiceTx(
    tx: Prisma.TransactionClient,
    reference: CreditCardInvoiceReferenceInput
  ): Promise<{ invoiceId: number; isExternalSettlement: boolean }> {
    const existingInvoice = await tx.creditCardInvoice.findUnique({
      where: {
        unique_credit_card_invoice_reference: {
          accountId: reference.accountId,
          referenceYear: reference.referenceYear,
          referenceMonth: reference.referenceMonth
        }
      },
      include: {
        paymentTransaction: {
          select: {
            id: true,
            status: true,
            effectiveDate: true,
            date: true
          }
        }
      }
    });

    const invoiceStatus = resolveCreditCardInvoiceStatus(reference.closingDate, false);
    const allowExternalSettlement = reference.allowExternalSettlement ?? false;
    const allowPaidInvoiceSettlement =
      reference.allowPaidInvoiceSettlement ?? allowExternalSettlement;
    const invoiceIsPaid = this.isCreditCardInvoicePaid(existingInvoice);
    if (invoiceIsPaid && !allowPaidInvoiceSettlement) {
      throw new Error('A fatura selecionada ja esta paga. Escolha uma fatura aberta ou altere a data da compra.');
    }

    const isExternalSettlement =
      (invoiceIsPaid && allowPaidInvoiceSettlement) ||
      (!existingInvoice && allowExternalSettlement);

    if (existingInvoice) {
      const settlementType = invoiceIsPaid ? existingInvoice.settlementType : null;
      const settledAt = invoiceIsPaid ? existingInvoice.settledAt || reference.dueDate : null;
      const updated = await tx.creditCardInvoice.update({
        where: { id: existingInvoice.id },
        data: {
          closingDate: reference.closingDate,
          dueDate: reference.dueDate,
          status: invoiceIsPaid ? CreditCardInvoiceStatus.PAID : invoiceStatus,
          settlementType,
          settledAt
        }
      });

      return {
        invoiceId: updated.id,
        isExternalSettlement
      };
    }

    const created = await tx.creditCardInvoice.create({
      data: {
        accountId: reference.accountId,
        referenceYear: reference.referenceYear,
        referenceMonth: reference.referenceMonth,
        closingDate: reference.closingDate,
        dueDate: reference.dueDate,
        status: isExternalSettlement ? CreditCardInvoiceStatus.PAID : invoiceStatus,
        settlementType: isExternalSettlement
          ? CreditCardInvoiceSettlementType.EXTERNAL
          : null,
        settledAt: isExternalSettlement ? reference.dueDate : null
      }
    });

    return {
      invoiceId: created.id,
      isExternalSettlement
    };
  }

  private static async syncCreditCardInvoiceTx(
    tx: Prisma.TransactionClient,
    invoiceId: number
  ): Promise<void> {
    const invoice = await tx.creditCardInvoice.findUnique({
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
      return;
    }

    const totals = await calculateCreditCardInvoiceTotals(tx, invoiceId);
    const totalAmount = totals.totalAmount;
    const completedPayments = invoice.payments
      .filter((payment) => payment.transaction.status === TransactionStatus.COMPLETED)
      .sort((left, right) => right.paymentDate.getTime() - left.paymentDate.getTime());
    const latestPayment = completedPayments[0] ?? null;
    const hasExternalSettlements = totals.externalSettlementCount > 0;

    if (totals.transactionCount === 0 && totals.paymentAmount.eq(0) && !hasExternalSettlements) {
      await tx.creditCardInvoice.delete({
        where: { id: invoiceId }
      });
      return;
    }

    const lifecycleStatus = resolveCreditCardInvoiceStatus(invoice.closingDate, false);
    const isSettled =
      lifecycleStatus === CreditCardInvoiceStatus.CLOSED &&
      totals.outstandingAmount.lte(0) &&
      (completedPayments.length > 0 || hasExternalSettlements);
    const settlementType = isSettled
      ? completedPayments.length > 0
        ? CreditCardInvoiceSettlementType.TRANSFER
        : CreditCardInvoiceSettlementType.EXTERNAL
      : null;
    const settledAt = isSettled
      ? latestPayment?.paymentDate || invoice.settledAt || invoice.dueDate
      : null;

    await tx.creditCardInvoice.update({
      where: { id: invoiceId },
      data: {
        totalAmount,
        paymentTransactionId: latestPayment?.transactionId ?? null,
        status: isSettled ? CreditCardInvoiceStatus.PAID : lifecycleStatus,
        settlementType,
        settledAt
      }
    });
  }

  private static async syncCreditCardInvoicesTx(
    tx: Prisma.TransactionClient,
    invoiceIds: Array<number | null | undefined>
  ): Promise<void> {
    const uniqueInvoiceIds = Array.from(
      new Set(invoiceIds.filter((invoiceId): invoiceId is number => typeof invoiceId === 'number'))
    );

    for (const invoiceId of uniqueInvoiceIds) {
      await this.syncCreditCardInvoiceTx(tx, invoiceId);
    }
  }

  private static async syncCreditCardInvoicesByPaymentTransactionTx(
    tx: Prisma.TransactionClient,
    transactionId: number
  ): Promise<void> {
    const [legacyInvoices, paymentEntries] = await Promise.all([
      tx.creditCardInvoice.findMany({
        where: {
          paymentTransactionId: transactionId
        },
        select: {
          id: true
        }
      }),
      tx.creditCardInvoicePayment.findMany({
        where: { transactionId },
        select: { invoiceId: true }
      })
    ]);

    await this.syncCreditCardInvoicesTx(tx, [
      ...legacyInvoices.map((invoice) => invoice.id),
      ...paymentEntries.map((payment) => payment.invoiceId)
    ]);
  }

  private static async getGroupedPurchaseTransactionsTx(
    tx: Prisma.TransactionClient,
    purchaseGroupId: string,
    companyId: number
  ) {
    return tx.financialTransaction.findMany({
      where: {
        purchaseGroupId,
        companyId
      },
      include: {
        creditCardInvoice: {
          include: {
            paymentTransaction: {
              select: {
                id: true,
                status: true
              }
            }
          }
        }
      },
      orderBy: [
        { installmentNumber: 'asc' },
        { id: 'asc' }
      ]
    });
  }

  private static ensureGroupedPurchaseEditableFields(
    data: Partial<{
      description: string;
      amount: number | string;
      date: Date;
      dueDate?: Date | null;
      effectiveDate?: Date | null;
      type: TransactionType;
      status: TransactionStatus;
      notes?: string;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
      tags?: string[];
      installmentNumber?: number | null;
      totalInstallments?: number | null;
      purchaseScope?: PurchaseScope;
    }>
  ) {
    const forbiddenKeys: Array<keyof typeof data> = [
      'date',
      'dueDate',
      'effectiveDate',
      'type',
      'status',
      'fromAccountId',
      'toAccountId',
      'installmentNumber',
      'totalInstallments'
    ];

    const hasForbiddenChanges = forbiddenKeys.some((key) => data[key] !== undefined);
    if (hasForbiddenChanges) {
      throw new Error('Compras parceladas no cartão permitem editar apenas descrição, valor, categoria, tags e observações');
    }
  }

  private static async assertGroupedPurchaseMutationAllowedTx(
    tx: Prisma.TransactionClient,
    purchaseGroupId: string,
    companyId: number,
    scope: PurchaseScope,
    currentTransactionId: number,
    options: { allowPaidExternalSingle?: boolean } = {}
  ) {
    const groupedTransactions = await this.getGroupedPurchaseTransactionsTx(
      tx,
      purchaseGroupId,
      companyId
    );

    if (groupedTransactions.length === 0) {
      throw new Error('Compra parcelada nao encontrada');
    }

    const currentTransactionIndex = groupedTransactions.findIndex(
      (transaction) => transaction.id === currentTransactionId
    );
    const currentTransaction =
      currentTransactionIndex >= 0 ? groupedTransactions[currentTransactionIndex] : null;

    if (!currentTransaction) {
      throw new Error('Parcela nao encontrada na compra agrupada');
    }

    const allowPaidExternalSingle =
      Boolean(options.allowPaidExternalSingle) &&
      scope === 'SINGLE' &&
      Boolean(currentTransaction.isExternalCreditCardSettlement) &&
      currentTransaction.creditCardInvoice?.status === CreditCardInvoiceStatus.PAID;

    const hasPaidInvoice = groupedTransactions.some(
      (transaction) =>
        transaction.creditCardInvoice?.status === CreditCardInvoiceStatus.PAID
    );

    if (scope === 'PURCHASE' && hasPaidInvoice) {
      throw new Error('Não é possível alterar a compra inteira porque existe parcela em fatura paga');
    }

    if (scope === 'PURCHASE') {
      return groupedTransactions;
    }

    if (
      currentTransaction.creditCardInvoice?.status === CreditCardInvoiceStatus.PAID &&
      !allowPaidExternalSingle
    ) {
      throw new Error('Não é possível alterar parcela que pertence a fatura paga');
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const currentScheduledDate = new Date(
      currentTransaction.scheduledDate ||
        currentTransaction.dueDate ||
        currentTransaction.date
    );
    currentScheduledDate.setHours(0, 0, 0, 0);

    if (currentScheduledDate <= today && !allowPaidExternalSingle) {
      throw new Error('Ajustes individuais sao permitidos apenas para parcelas futuras e nao pagas');
    }

    if (scope === 'SINGLE') {
      return [currentTransaction];
    }

    const futureTransactions = groupedTransactions.slice(currentTransactionIndex);

    if (futureTransactions.length <= 1) {
      throw new Error('Nao ha parcelas futuras adicionais para aplicar este ajuste');
    }

    const paidFutureTransaction = futureTransactions.find(
      (transaction) =>
        transaction.creditCardInvoice?.status === CreditCardInvoiceStatus.PAID
    );

    if (paidFutureTransaction) {
      throw new Error('Não é possível alterar esta parcela e as futuras porque existe parcela selecionada em fatura paga');
    }

    return futureTransactions;
  }

  private static async updateSingleTransactionRecordTx(
    tx: Prisma.TransactionClient,
    originalTxn: any,
    data: Partial<{
      description: string;
      amount: number | string;
      date: Date;
      dueDate?: Date | null;
      effectiveDate?: Date | null;
      type: TransactionType;
      status: TransactionStatus;
      notes?: string;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
      tags?: string[];
      installmentNumber?: number | null;
      totalInstallments?: number | null;
    }>,
    companyId: number
  ): Promise<FinancialTransaction> {
    if (originalTxn.companyId !== companyId) {
      throw new Error(`Transaction ${originalTxn.id} does not belong to company ${companyId}`);
    }

    if (originalTxn.bizzPurchaseId) {
      await this.validateBizzPurchaseUpdateTx(tx, originalTxn, data);
    }

    if (originalTxn.archivedAt) {
      throw new Error('Transacoes arquivadas precisam ser desarquivadas antes da exclusao');
    }

    const linkedRefunds = await tx.financialTransaction.aggregate({
      where: {
        refundOfTransactionId: originalTxn.id,
        creditCardCreditKind: CreditCardCreditKind.REFUND,
        status: TransactionStatus.COMPLETED,
        archivedAt: null
      },
      _sum: { amount: true },
      _count: { _all: true }
    });
    const refundedAmount = linkedRefunds._sum.amount ?? new Prisma.Decimal(0);
    if (linkedRefunds._count._all > 0) {
      const nextAmount = data.amount === undefined
        ? new Prisma.Decimal(originalTxn.amount)
        : parseDecimal(data.amount);
      const nextType = data.type ?? originalTxn.type;
      const nextStatus = data.status ?? originalTxn.status;
      const nextFromAccountId = data.fromAccountId === undefined
        ? originalTxn.fromAccountId
        : data.fromAccountId;

      if (
        nextType !== TransactionType.EXPENSE ||
        nextStatus === TransactionStatus.CANCELED ||
        nextFromAccountId !== originalTxn.fromAccountId
      ) {
        throw new Error('A compra possui estornos vinculados e nao pode ter sua natureza, cartao ou status alterados');
      }
      if (nextAmount.lt(refundedAmount)) {
        throw new Error(`O valor da compra nao pode ser menor que o total ja estornado (${refundedAmount.toFixed(2)})`);
      }
    }

    if (originalTxn.creditCardCreditKind) {
      const nextAmount = data.amount === undefined
        ? new Prisma.Decimal(originalTxn.amount)
        : parseDecimal(data.amount);
      const nextType = data.type ?? originalTxn.type;
      const nextToAccountId = data.toAccountId === undefined
        ? originalTxn.toAccountId
        : data.toAccountId;

      if (nextAmount.lte(0)) {
        throw new Error('O valor do credito deve ser positivo');
      }
      if (
        nextType !== TransactionType.INCOME ||
        nextToAccountId !== originalTxn.toAccountId ||
        (data.fromAccountId !== undefined && data.fromAccountId !== null)
      ) {
        throw new Error('A natureza e o cartao de um credito de fatura nao podem ser alterados');
      }

      if (
        originalTxn.creditCardCreditKind === CreditCardCreditKind.REFUND &&
        originalTxn.refundOfTransactionId &&
        (data.status ?? originalTxn.status) === TransactionStatus.COMPLETED
      ) {
        const [originalPurchase, otherRefunds] = await Promise.all([
          tx.financialTransaction.findUnique({
            where: { id: originalTxn.refundOfTransactionId },
            select: { amount: true, fromAccountId: true }
          }),
          tx.financialTransaction.aggregate({
            where: {
              refundOfTransactionId: originalTxn.refundOfTransactionId,
              creditCardCreditKind: CreditCardCreditKind.REFUND,
              status: TransactionStatus.COMPLETED,
              archivedAt: null,
              id: { not: originalTxn.id }
            },
            _sum: { amount: true }
          })
        ]);
        if (!originalPurchase || originalPurchase.fromAccountId !== originalTxn.toAccountId) {
          throw new Error('Compra original do estorno nao encontrada neste cartao');
        }

        const otherRefundedAmount = otherRefunds._sum.amount ?? new Prisma.Decimal(0);
        if (otherRefundedAmount.plus(nextAmount).gt(originalPurchase.amount)) {
          throw new Error(
            `O estorno excede o saldo restante da compra (${originalPurchase.amount.minus(otherRefundedAmount).toFixed(2)})`
          );
        }
      }
    }

    const accountsToLock = new Set<number>();
    if (originalTxn.fromAccountId) accountsToLock.add(originalTxn.fromAccountId);
    if (originalTxn.toAccountId) accountsToLock.add(originalTxn.toAccountId);
    if (data.fromAccountId) accountsToLock.add(data.fromAccountId);
    if (data.toAccountId) accountsToLock.add(data.toAccountId);

    const sortedAccountIds = Array.from(accountsToLock).sort((a, b) => a - b);

    for (const accountId of sortedAccountIds) {
      await tx.$queryRaw`
        SELECT id FROM "FinancialAccount"
        WHERE id = ${accountId}
        FOR UPDATE NOWAIT
      `;
    }

    if (originalTxn.bizzPurchaseId && originalTxn.status === 'PENDING' && data.status === 'COMPLETED') {
      const payingAccountId = data.fromAccountId ?? originalTxn.fromAccountId;
      const payingAccount = await tx.financialAccount.findUniqueOrThrow({ where: { id: payingAccountId! } });
      if (!payingAccount.isActive || payingAccount.companyId !== companyId || payingAccount.type === 'CREDIT_CARD' || payingAccount.isSystemManaged)
        throw new Error('Selecione uma conta de pagamento ativa desta empresa.');
      await this.validateBusinessRules({ type: 'EXPENSE', fromAccountId: payingAccountId }, parseDecimal(data.amount ?? originalTxn.amount), [payingAccount]);
    }

    if (originalTxn.status === 'COMPLETED' && !originalTxn.isExternalCreditCardSettlement) {
      await this.reverseAccountBalancesAtomic(tx, {
        type: originalTxn.type,
        amount: originalTxn.amount,
        fromAccountId: originalTxn.fromAccountId,
        toAccountId: originalTxn.toAccountId
      });
    }

    const nextType = data.type ?? originalTxn.type;
    const nextCategoryId = data.categoryId !== undefined ? data.categoryId : originalTxn.categoryId;

    await this.validateCategoryAssignmentTx(tx, {
      companyId,
      transactionType: nextType,
      categoryId: nextCategoryId
    });

    const updatedData: Prisma.FinancialTransactionUpdateInput = {};

    if (originalTxn.bizzPurchaseId && data.status === TransactionStatus.COMPLETED) {
      updatedData.paidAmount = parseDecimal(data.amount ?? originalTxn.amount);
    }

    if (data.description !== undefined) updatedData.description = data.description;
    if (data.amount !== undefined) updatedData.amount = parseDecimal(data.amount);
    if (data.date !== undefined) updatedData.date = data.date;
    if (data.dueDate !== undefined) updatedData.dueDate = data.dueDate;
    if (data.effectiveDate !== undefined) updatedData.effectiveDate = data.effectiveDate;
    if (data.type !== undefined) updatedData.type = data.type;
    if (data.status !== undefined) updatedData.status = data.status;
    if (data.notes !== undefined) updatedData.notes = data.notes;
    if (data.installmentNumber !== undefined) updatedData.installmentNumber = data.installmentNumber;
    if (data.totalInstallments !== undefined) updatedData.totalInstallments = data.totalInstallments;
    if (data.fromAccountId !== undefined) {
      updatedData.fromAccount = data.fromAccountId
        ? { connect: { id: data.fromAccountId } }
        : { disconnect: true };
    }
    if (data.toAccountId !== undefined) {
      updatedData.toAccount = data.toAccountId
        ? { connect: { id: data.toAccountId } }
        : { disconnect: true };
    }
    if (data.categoryId !== undefined) {
      updatedData.category = data.categoryId
        ? { connect: { id: data.categoryId } }
        : { disconnect: true };
    }
    if (data.tags !== undefined) {
      const normalizedTags = this.normalizeTagNames(data.tags);

      updatedData.tags = {
        set: [],
        ...(normalizedTags.length > 0
          ? {
              connectOrCreate: normalizedTags.map((tagName) => ({
                where: {
                  name_companyId: {
                    name: tagName,
                    companyId
                  }
                },
                create: {
                  name: tagName,
                  company: {
                    connect: { id: companyId }
                  }
                }
              }))
            }
          : {})
      };
    }

    const updated = await tx.financialTransaction.update({
      where: { id: originalTxn.id },
      data: updatedData
    });

    const newStatus = data.status ?? originalTxn.status;
    if (newStatus === TransactionStatus.COMPLETED && !updated.isExternalCreditCardSettlement) {
      await this.updateAccountBalancesAtomic(tx, {
        transactionId: updated.id,
        type: updated.type,
        amount: updated.amount,
        fromAccountId: updated.fromAccountId,
        toAccountId: updated.toAccountId
      });

      await this.verifyBalanceIntegrity(tx, sortedAccountIds);
    }

    await this.syncCreditCardInvoicesTx(tx, [
      originalTxn.creditCardInvoiceId,
      updated.creditCardInvoiceId
    ]);
    await this.syncCreditCardInvoicesByPaymentTransactionTx(tx, updated.id);

    return updated;
  }

  static async adjustReconciledFixedAmountTx(
    tx: Prisma.TransactionClient, occurrence: FinancialTransaction, amount: Prisma.Decimal, companyId: number
  ): Promise<void> {
    await this.updateSingleTransactionRecordTx(tx, occurrence, { amount: amount.toFixed(2) }, companyId);
  }

  private static async deleteSingleTransactionRecordTx(
    tx: Prisma.TransactionClient,
    originalTxn: any,
    companyId: number
  ): Promise<void> {
    if (originalTxn.companyId !== companyId) {
      throw new Error(`Transaction ${originalTxn.id} does not belong to company ${companyId}`);
    }
    if (originalTxn.bizzPurchaseId) {
      throw new Error('Esta parcela pertence a uma compra do Bizz. Cancele a compra pelo Bizz.');
    }

    const linkedRefundCount = await tx.financialTransaction.count({
      where: { refundOfTransactionId: originalTxn.id }
    });
    if (linkedRefundCount > 0) {
      throw new Error('A compra possui estornos vinculados. Exclua os estornos antes de excluir a compra');
    }

    const accountsToLock = new Set<number>();
    if (originalTxn.fromAccountId) accountsToLock.add(originalTxn.fromAccountId);
    if (originalTxn.toAccountId) accountsToLock.add(originalTxn.toAccountId);

    const sortedAccountIds = Array.from(accountsToLock).sort((a, b) => a - b);
    for (const accountId of sortedAccountIds) {
      await tx.$queryRaw`
        SELECT id FROM "FinancialAccount"
        WHERE id = ${accountId}
        FOR UPDATE NOWAIT
      `;
    }

    if (originalTxn.status === 'COMPLETED' && !originalTxn.isExternalCreditCardSettlement) {
      await this.reverseAccountBalancesAtomic(tx, {
        type: originalTxn.type,
        amount: originalTxn.amount,
        fromAccountId: originalTxn.fromAccountId,
        toAccountId: originalTxn.toAccountId
      });

      await this.verifyBalanceIntegrity(tx, sortedAccountIds);
    }

    const [legacyPaymentLinkedInvoices, paymentEntries] = await Promise.all([
      tx.creditCardInvoice.findMany({
        where: {
          paymentTransactionId: originalTxn.id
        },
        select: {
          id: true
        }
      }),
      tx.creditCardInvoicePayment.findMany({
        where: { transactionId: originalTxn.id },
        select: { invoiceId: true }
      })
    ]);
    const paymentLinkedInvoiceIds = Array.from(new Set([
      ...legacyPaymentLinkedInvoices.map((invoice) => invoice.id),
      ...paymentEntries.map((payment) => payment.invoiceId)
    ]));

    await tx.$executeRaw`
      DELETE FROM "_FinancialTagToFinancialTransaction" WHERE "B" = ${originalTxn.id}
    `;

    await tx.financialTransaction.delete({
      where: { id: originalTxn.id }
    });

    if (originalTxn.installmentPlanId) {
      const remainingInstallments = await tx.financialTransaction.count({
        where: {
          installmentPlanId: originalTxn.installmentPlanId
        }
      });

      if (remainingInstallments === 0) {
        await tx.installmentPlan.delete({
          where: { id: originalTxn.installmentPlanId }
        });
      }
    }

    await this.syncCreditCardInvoicesTx(tx, [originalTxn.creditCardInvoiceId]);
    await this.syncCreditCardInvoicesTx(
      tx,
      paymentLinkedInvoiceIds
    );
  }

  // Both Cash and Bizz use this guard and the same balance mutation path.
  private static async validateBizzPurchaseUpdateTx(
    tx: Prisma.TransactionClient,
    original: FinancialTransaction,
    data: Partial<{
      description: string;
      amount: number | string;
      date: Date;
      type: TransactionType;
      status: TransactionStatus;
      fromAccountId: number | null;
      toAccountId: number | null;
      installmentNumber: number | null;
      totalInstallments: number | null;
      effectiveDate: Date | null;
    }>
  ) {
    for (const field of ['description', 'type', 'toAccountId', 'installmentNumber', 'totalInstallments'] as const) {
      if (data[field] !== undefined && data[field] !== original[field])
        throw new Error('Os dados comerciais desta parcela são definidos pela compra no Bizz.');
    }
    if (data.date && data.date.toISOString().slice(0, 10) !== original.date.toISOString().slice(0, 10))
      throw new Error('A data desta parcela é definida pela compra no Bizz.');
    const paying = original.status === 'PENDING' && data.status === 'COMPLETED';
    if (data.status && data.status !== original.status && !paying)
      throw new Error('Cancele a compra pelo Bizz. Pagamentos registrados não podem ser reabertos por esta operação.');
    if (data.amount !== undefined && !parseDecimal(data.amount).eq(original.amount) && !paying)
      throw new Error('O valor da parcela é definido pela compra. Ajustes de valor são permitidos na quitação.');
    if (original.status !== 'PENDING' && (
      (data.fromAccountId !== undefined && data.fromAccountId !== original.fromAccountId) ||
      (data.effectiveDate !== undefined && data.effectiveDate?.toISOString().slice(0, 10) !== original.effectiveDate?.toISOString().slice(0, 10))
    )) throw new Error('Os dados de um pagamento registrado não podem ser alterados por esta operação.');
    const accountId = data.fromAccountId === undefined ? original.fromAccountId : data.fromAccountId;
    const account = accountId ? await tx.financialAccount.findFirst({ where: { id: accountId, companyId: original.companyId, isActive: true, isSystemManaged: false, type: { not: 'CREDIT_CARD' } } }) : null;
    if (!account) throw new Error('Selecione uma conta de pagamento ativa desta empresa.');
    if (paying) {
      const amount = parseDecimal(data.amount ?? original.amount);
      if (amount.lte(0) || amount.gte('1000000000000')) throw new Error('Informe um valor de pagamento válido.');
      if (!data.effectiveDate || Number.isNaN(data.effectiveDate.getTime())) throw new Error('Informe a data do pagamento.');
    }
  }

  static async settleBizzPurchaseTransactionTx(
    tx: Prisma.TransactionClient,
    original: FinancialTransaction,
    data: { amount: string; effectiveDate: Date; fromAccountId: number }
  ) {
    if (!original.bizzPurchaseId || original.status !== 'PENDING') throw new Error('Parcela indisponível para pagamento.');
    return this.updateSingleTransactionRecordTx(tx, original, { ...data, status: 'COMPLETED' }, original.companyId);
  }

  /**
   * CRITICAL: Update transaction with same safety guarantees
   */
  static async updateTransaction(
    id: number,
    data: Partial<{
      description: string;
      amount: number | string;
      date: Date;
      dueDate?: Date | null;
      effectiveDate?: Date | null;
      type: TransactionType;
      status: TransactionStatus;
      notes?: string;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
      tags?: string[];
      installmentNumber?: number | null;
      totalInstallments?: number | null;
      purchaseScope?: PurchaseScope;
    }>,
    companyId: number
  ): Promise<FinancialTransaction> {
    const transactionId = `update_${id}_${Date.now()}`;

    return prisma.$transaction(async (tx) => {
      const original = await tx.$queryRaw`
        SELECT * FROM "FinancialTransaction" 
        WHERE id = ${id} 
        FOR UPDATE NOWAIT
      ` as any[];

      if (!original || original.length === 0) {
        throw new Error(`Transaction ${id} not found`);
      }

      const originalTxn = original[0];
      if (originalTxn.archivedAt) {
        throw new Error('Transacoes arquivadas precisam ser desarquivadas antes de editar');
      }
      const [invoicePayment, legacyPaidInvoice] = await Promise.all([
        tx.creditCardInvoicePayment.findUnique({
          where: { transactionId: id },
          select: { id: true }
        }),
        tx.creditCardInvoice.findFirst({
          where: { paymentTransactionId: id },
          select: { id: true }
        })
      ]);
      if (invoicePayment || legacyPaidInvoice) {
        throw new Error(
          'Pagamentos de fatura nao podem ser editados como transacoes comuns. Exclua o pagamento e registre-o novamente.'
        );
      }
      const purchaseScope: PurchaseScope =
        data.purchaseScope ??
        (originalTxn.purchaseGroupId ? 'PURCHASE' : 'SINGLE');

      const { purchaseScope: _ignoredScope, ...updatePayload } = data;

      let updatedTransaction: FinancialTransaction;

      if (originalTxn.purchaseGroupId) {
        const groupedUpdatePayload = {
          description: updatePayload.description,
          amount: updatePayload.amount,
          notes: updatePayload.notes,
          categoryId: updatePayload.categoryId,
          tags: updatePayload.tags
        };

        this.ensureGroupedPurchaseEditableFields(groupedUpdatePayload);

        const groupedTransactions = await this.assertGroupedPurchaseMutationAllowedTx(
          tx,
          originalTxn.purchaseGroupId,
          companyId,
          purchaseScope,
          id
        );

        const updates = [];
        for (const groupedTransaction of groupedTransactions) {
          updates.push(
            await this.updateSingleTransactionRecordTx(
              tx,
              groupedTransaction,
              groupedUpdatePayload,
              companyId
            )
          );
        }

        updatedTransaction =
          updates.find((transaction) => transaction.id === id) || updates[0];
      } else {
        updatedTransaction = await this.updateSingleTransactionRecordTx(
          tx,
          originalTxn,
          updatePayload,
          companyId
        );
      }

      logger.info('Financial transaction updated successfully', {
        transactionId,
        dbTransactionId: id,
        originalStatus: originalTxn.status,
        newStatus: updatedTransaction.status,
        purchaseScope
      });

      return updatedTransaction;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000
    });
  }

  /**
   * CRITICAL: Reverse account balance changes atomically
   * @private
   */
  private static async reverseAccountBalancesAtomic(
    tx: Prisma.TransactionClient,
    data: {
      type: TransactionType;
      amount: any;
      fromAccountId: number | null;
      toAccountId: number | null;
    }
  ): Promise<void> {
    
    const { type, amount, fromAccountId, toAccountId } = data;
    const amountDecimal = parseDecimal(amount);

    if (type === 'INCOME' && toAccountId) {
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance - ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${toAccountId}
      `;
    } 
    else if (type === 'EXPENSE' && fromAccountId) {
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance + ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${fromAccountId}
      `;
    } 
    else if (type === 'TRANSFER' && fromAccountId && toAccountId) {
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance + ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${fromAccountId}
      `;
      
      await tx.$executeRaw`
        UPDATE "FinancialAccount" 
        SET balance = balance - ${amountDecimal}, "updatedAt" = NOW()
        WHERE id = ${toAccountId}
      `;
    }
  }

  /**
   * Validate transaction data integrity
   * @private
   */
  private static validateTransactionData(
    type: TransactionType,
    fromAccountId?: number | null,
    toAccountId?: number | null,
    allowMissingAccount = false
  ): void {
    if (type === 'INCOME' && !toAccountId && !allowMissingAccount) {
      throw new Error('Income transactions require destination account');
    }
    if (type === 'EXPENSE' && !fromAccountId && !allowMissingAccount) {
      throw new Error('Expense transactions require source account');
    }
    if (type === 'TRANSFER') {
      if (!fromAccountId) throw new Error('Transfers require source account');
      if (!toAccountId) throw new Error('Transfers require destination account');
      if (fromAccountId === toAccountId) throw new Error('Source and destination accounts must be different');
    }
  }

  private static assertPendingArchivableTransaction(transaction: {
    bizzPurchaseId?: string | null;
    archivedAt?: Date | null;
    status: TransactionStatus;
    type: TransactionType;
    entryKind?: FinancialTransactionEntryKind | null;
    purchaseGroupId?: string | null;
    creditCardInvoiceId?: number | null;
    isCreditCardInvoicePayment?: boolean | null;
  }): void {
    if (transaction.bizzPurchaseId) throw new Error('Esta parcela pertence a uma compra do Bizz e não pode ser arquivada.');
    if (transaction.status !== TransactionStatus.PENDING) {
      throw new Error('Apenas transacoes pendentes podem ser arquivadas');
    }

    if (transaction.type === TransactionType.TRANSFER) {
      throw new Error('Arquivamento ainda nao esta disponivel para transferencias');
    }

    if (
      transaction.purchaseGroupId ||
      transaction.creditCardInvoiceId ||
      transaction.isCreditCardInvoicePayment
    ) {
      throw new Error('Arquivamento ainda nao esta disponivel para transacoes de cartao');
    }

    if (
      transaction.entryKind &&
      transaction.entryKind !== FinancialTransactionEntryKind.NORMAL
    ) {
      throw new Error('Apenas transacoes operacionais podem ser arquivadas');
    }
  }

  // ============================================
  // EXISTING METHODS (UNCHANGED)
  // ============================================

  static async deleteTransaction(
    id: number,
    options: {
      companyId: number;
      scope?: PurchaseScope;
    }
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const transaction = await tx.$queryRaw`
        SELECT * FROM "FinancialTransaction" WHERE id = ${id} FOR UPDATE NOWAIT
      ` as any[];

      if (!transaction || transaction.length === 0) {
        throw new Error(`Transaction ${id} not found`);
      }

      const originalTxn = transaction[0];
      const scope: PurchaseScope =
        options.scope ??
        (originalTxn.purchaseGroupId ? 'PURCHASE' : 'SINGLE');

      if (originalTxn.purchaseGroupId) {
        const allowPaidExternalSingleDelete =
          scope === 'SINGLE' && Boolean(originalTxn.isExternalCreditCardSettlement);
        const groupedTransactions = await this.assertGroupedPurchaseMutationAllowedTx(
          tx,
          originalTxn.purchaseGroupId,
          options.companyId,
          scope,
          id,
          { allowPaidExternalSingle: allowPaidExternalSingleDelete }
        );

        for (const groupedTransaction of groupedTransactions) {
          await this.deleteSingleTransactionRecordTx(
            tx,
            groupedTransaction,
            options.companyId
          );
        }
      } else {
        await this.deleteSingleTransactionRecordTx(tx, originalTxn, options.companyId);
      }

      logger.info('Financial transaction deleted successfully', {
        transactionId: id,
        scope
      });
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000
    });
  }

  static async updateTransactionStatus(
    id: number,
    status: TransactionStatus,
    companyId: number
  ): Promise<FinancialTransaction> {
    return this.updateTransaction(id, { status }, companyId);
  }

  static async archivePendingTransaction(
    id: number,
    companyId: number,
    userId: number
  ): Promise<any> {
    await prisma.$transaction(async (tx) => {
      const transaction = await tx.$queryRaw`
        SELECT * FROM "FinancialTransaction" WHERE id = ${id} FOR UPDATE NOWAIT
      ` as any[];

      if (!transaction || transaction.length === 0) {
        throw new Error(`Transaction ${id} not found`);
      }

      const originalTxn = transaction[0];
      if (originalTxn.companyId !== companyId) {
        throw new Error(`Transaction ${id} does not belong to company ${companyId}`);
      }

      if (originalTxn.archivedAt) {
        return;
      }

      this.assertPendingArchivableTransaction(originalTxn);

      await tx.financialTransaction.update({
        where: { id },
        data: {
          archivedAt: new Date(),
          archivedBy: userId
        }
      });
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000
    });

    return this.getTransactionById(id);
  }

  static async unarchivePendingTransaction(
    id: number,
    companyId: number
  ): Promise<any> {
    await prisma.$transaction(async (tx) => {
      const transaction = await tx.$queryRaw`
        SELECT * FROM "FinancialTransaction" WHERE id = ${id} FOR UPDATE NOWAIT
      ` as any[];

      if (!transaction || transaction.length === 0) {
        throw new Error(`Transaction ${id} not found`);
      }

      const originalTxn = transaction[0];
      if (originalTxn.companyId !== companyId) {
        throw new Error(`Transaction ${id} does not belong to company ${companyId}`);
      }

      if (!originalTxn.archivedAt) {
        return;
      }

      this.assertPendingArchivableTransaction(originalTxn);

      await tx.financialTransaction.update({
        where: { id },
        data: {
          archivedAt: null,
          archivedBy: null
        }
      });
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000
    });

    return this.getTransactionById(id);
  }

  static async archiveProjectedOccurrence(params: {
    templateId: number;
    companyId: number;
    userId: number;
    occurrenceDate: Date;
  }): Promise<any> {
    const materialized = await FixedTransactionService.materializeOccurrence({
      templateId: params.templateId,
      companyId: params.companyId,
      userId: params.userId,
      occurrenceDate: params.occurrenceDate,
      enforceProjectionCutoff: true
    });

    const transactionId = materialized.transaction?.id;
    if (!transactionId) {
      throw new Error('Nao foi possivel materializar a ocorrencia projetada');
    }

    return this.archivePendingTransaction(transactionId, params.companyId, params.userId);
  }

  private static getTransactionListInclude(): Prisma.FinancialTransactionInclude {
    return {
      category: { select: { id: true, name: true, color: true } },
      fromAccount: { select: { id: true, name: true, type: true } },
      toAccount: { select: { id: true, name: true, type: true } },
      creditCardInvoice: {
        select: {
          id: true,
          referenceYear: true,
          referenceMonth: true,
          dueDate: true,
          status: true,
          settlementType: true
        }
      },
      paidInvoice: {
        select: {
          id: true,
          accountId: true,
          referenceYear: true,
          referenceMonth: true
        }
      },
      creditCardInvoicePayment: {
        select: {
          invoice: {
            select: {
              id: true,
              accountId: true,
              referenceYear: true,
              referenceMonth: true
            }
          }
        }
      },
      tags: { select: { id: true, name: true } },
      createdByUser: { select: { id: true, name: true } }
    };
  }

  private static getTransactionListShellInclude(): Prisma.FinancialTransactionInclude {
    return {
      paidInvoice: {
        select: {
          id: true,
          accountId: true,
          referenceYear: true,
          referenceMonth: true
        }
      },
      creditCardInvoicePayment: {
        select: {
          invoice: {
            select: {
              id: true,
              accountId: true,
              referenceYear: true,
              referenceMonth: true
            }
          }
        }
      }
    };
  }

  private static decorateMaterializedTransactionForList(transaction: any) {
    const { paidInvoice, creditCardInvoicePayment, ...baseTransaction } = transaction;
    const paymentInvoice = creditCardInvoicePayment?.invoice || paidInvoice;

    return {
      ...baseTransaction,
      isVirtual: false,
      isArchived: Boolean(transaction.archivedAt),
      isFixed: !!transaction.recurringTransactionId,
      fixedTemplateId: transaction.recurringTransactionId ?? null,
      virtualKey: undefined,
      isCreditCardInvoicePayment: Boolean(paymentInvoice),
      invoiceNavigation: paymentInvoice
        ? this.buildCreditCardInvoiceNavigation({
            accountId: paymentInvoice.accountId,
            realInvoiceId: paymentInvoice.id,
            referenceYear: paymentInvoice.referenceYear,
            referenceMonth: paymentInvoice.referenceMonth
          })
        : undefined
    };
  }

  private static async hydrateTransactionListPage(rows: any[]): Promise<any[]> {
    const materializedIds = rows
      .filter((row) =>
        typeof row?.id === 'number' &&
        !row.isVirtual &&
        !row.isProjected &&
        !row.isCreditCardInvoiceSummary
      )
      .map((row) => row.id);

    if (materializedIds.length === 0) {
      return rows;
    }

    const materialized = await prisma.financialTransaction.findMany({
      where: {
        id: { in: materializedIds }
      },
      include: this.getTransactionListInclude()
    });
    const materializedById = new Map(
      materialized.map((transaction) => [
        transaction.id,
        this.decorateMaterializedTransactionForList(transaction)
      ])
    );

    return rows.map((row) => {
      if (
        typeof row?.id !== 'number' ||
        row.isVirtual ||
        row.isProjected ||
        row.isCreditCardInvoiceSummary
      ) {
        return row;
      }

      return materializedById.get(row.id) ?? row;
    });
  }

  static async listTransactions(params: {
    companyId: number;
    startDate?: Date;
    endDate?: Date;
    dateField?: TransactionListDateField;
    includeCreditCardTransactions?: boolean;
    includeVirtualFixed?: boolean;
    ignoredState?: IgnoredTransactionState;
    types?: TransactionType[];
    status?: TransactionStatus;
    accountId?: number;
    categoryId?: number;
    categoryIds?: number[];
    search?: string;
    page?: number;
    pageSize?: number;
    accessFilter?: any;
    accessibleAccountIds?: number[];
  }): Promise<{ data: any[]; total: number; pages: number; summary: TransactionListSummary }> {
    const {
      companyId,
      startDate,
      endDate,
      dateField = 'date',
      includeCreditCardTransactions = true,
      includeVirtualFixed = true,
      ignoredState = 'ACTIVE',
      types,
      status,
      accountId,
      categoryId,
      categoryIds,
      search,
      page = 1,
      pageSize = 20,
      accessFilter,
      accessibleAccountIds
    } = params;

    if (!startDate || !endDate) {
      throw new Error('startDate e endDate sao obrigatorios para listar transacoes');
    }

    if (types && types.length === 0) {
      return {
        data: [],
        total: 0,
        pages: 1,
        summary: {
          incomeTotal: '0',
          expenseTotal: '0'
        }
      };
    }

    const hasExplicitCategoryIds = Array.isArray(categoryIds);
    const effectiveCategoryIds = hasExplicitCategoryIds
      ? Array.from(new Set(categoryIds || []))
      : categoryId
        ? [categoryId]
        : undefined;

    if (hasExplicitCategoryIds && (effectiveCategoryIds?.length ?? 0) === 0) {
      return {
        data: [],
        total: 0,
        pages: 1,
        summary: {
          incomeTotal: '0',
          expenseTotal: '0'
        }
      };
    }

    const normalizedStartDate = this.startOfDay(startDate);
    const normalizedEndDate = this.endOfDay(endDate);
    const normalizedSearch = search?.trim();
    const includesExpenseType = !types || types.includes(TransactionType.EXPENSE);
    const projectedDateField = this.getProjectedDateField(dateField);
    const shouldSummarizeCreditCardInvoices =
      includeCreditCardTransactions &&
      includesExpenseType &&
      projectedDateField !== null;
    const shouldExcludeCreditCardItemsFromMaterialized =
      !includeCreditCardTransactions || shouldSummarizeCreditCardInvoices;
    const whereFilters: Prisma.FinancialTransactionWhereInput[] = [
      { companyId },
      this.buildListDateWhere(dateField, normalizedStartDate, normalizedEndDate),
      buildOperationalTransactionWhere({ ignoredState })
    ];

    if (types && types.length > 0) {
      whereFilters.push({ type: { in: types } });
    }

    if (status) {
      whereFilters.push({ status });
    }

    if (effectiveCategoryIds && effectiveCategoryIds.length > 0) {
      whereFilters.push({
        categoryId: {
          in: effectiveCategoryIds
        }
      });
    }

    if (accountId) {
      whereFilters.push({
        OR: [
          { fromAccountId: accountId },
          { toAccountId: accountId }
        ]
      });
    }

    if (normalizedSearch) {
      whereFilters.push({
        OR: [
          { description: { contains: normalizedSearch, mode: 'insensitive' } },
          { notes: { contains: normalizedSearch, mode: 'insensitive' } }
        ]
      });
    }

    if (accessFilter) {
      whereFilters.push(accessFilter);
    }

    if (shouldExcludeCreditCardItemsFromMaterialized) {
      whereFilters.push({ creditCardInvoiceId: null });
    }

    const where: Prisma.FinancialTransactionWhereInput = { AND: whereFilters };

    const materialized = await prisma.financialTransaction.findMany({
      where,
      include: this.getTransactionListShellInclude()
    });

    const decoratedMaterialized = materialized.map((transaction: any) =>
      this.decorateMaterializedTransactionForList(transaction)
    );
    const visibleMaterialized = decoratedMaterialized;

    const buildResult = async (paramsForResult?: {
      virtualTransactions?: any[];
      allProjectedCreditCardVirtuals?: any[];
      matchingProjectedCreditCardVirtuals?: any[];
      includeProjected?: boolean;
    }) => {
      const virtualTransactions = paramsForResult?.virtualTransactions ?? [];
      const invoiceSummaryRows = shouldSummarizeCreditCardInvoices && ignoredState !== 'IGNORED'
        ? await this.buildCreditCardInvoiceSummaryRows({
            companyId,
            startDate: normalizedStartDate,
            endDate: normalizedEndDate,
            dateField: projectedDateField as CreditCardInvoiceSummaryDateField,
            includeProjected: paramsForResult?.includeProjected ?? false,
            status,
            accountId,
            categoryIds: effectiveCategoryIds,
            search: normalizedSearch,
            accessibleAccountIds,
            projectedTransactions: paramsForResult?.allProjectedCreditCardVirtuals ?? [],
            matchingProjectedTransactions: paramsForResult?.matchingProjectedCreditCardVirtuals ?? []
          })
        : [];

      const merged = [...visibleMaterialized, ...virtualTransactions, ...invoiceSummaryRows];
      const sorted = this.sortTransactionsForList(merged);
      const total = sorted.length;
      const pages = Math.ceil(total / pageSize) || 1;
      const pagedRows = sorted.slice((page - 1) * pageSize, page * pageSize);
      const data = await this.hydrateTransactionListPage(pagedRows);

      return {
        data,
        total,
        pages,
        summary: this.buildTransactionListSummary(merged)
      };
    };

    if (!includeVirtualFixed || ignoredState === 'IGNORED') {
      return buildResult();
    }

    const includesProjectableType =
      !types || types.some((transactionType) => transactionType !== TransactionType.TRANSFER);

    // Transações virtuais de fixas sempre são PENDING e nunca TRANSFER.
    if (!projectedDateField || (status && status !== TransactionStatus.PENDING) || !includesProjectableType) {
      return buildResult();
    }

    const projectionCutoffDate = FixedTransactionService.getProjectionCutoffDate(new Date());
    const projectionStart =
      normalizedStartDate > projectionCutoffDate ? normalizedStartDate : projectionCutoffDate;

    const virtualTransactions: any[] = [];
    const allProjectedCreditCardVirtuals: any[] = [];
    const matchingProjectedCreditCardVirtuals: any[] = [];

    if (projectionStart <= normalizedEndDate) {
      const projectedOccurrences = await FixedTransactionService.listMissingProjectedOccurrences({
        companyId,
        rangeStart: projectionStart,
        rangeEnd: normalizedEndDate,
        accessibleAccountIds,
        templateFilter: (template) => {
          if (types && !types.includes(template.type)) {
            return false;
          }

          if (this.isUnsupportedFixedCreditCardTemplate(template)) {
            return false;
          }

          if (
            effectiveCategoryIds &&
            (!template.categoryId || !effectiveCategoryIds.includes(template.categoryId))
          ) {
            return false;
          }

          if (accountId) {
            const matchesAccount =
              template.fromAccountId === accountId || template.toAccountId === accountId;
            if (!matchesAccount) {
              return false;
            }
          }

          if (normalizedSearch) {
            const normalizedTemplateText = `${template.description ?? ''} ${template.notes ?? ''}`.toLowerCase();
            if (!normalizedTemplateText.includes(normalizedSearch.toLowerCase())) {
              return false;
            }
          }

          return true;
        }
      });

      for (const occurrence of projectedOccurrences) {
        const virtualTransaction = this.buildProjectedVirtualTransaction(
          occurrence.template,
          occurrence.occurrenceDate
        );
        const projectedComparisonDate =
          projectedDateField === 'dueDate' ? virtualTransaction.dueDate : virtualTransaction.date;

        if (projectedComparisonDate < projectionStart || projectedComparisonDate > normalizedEndDate) {
          continue;
        }

        const isCreditCardVirtual = this.isCreditCardRelatedTransactionForList(virtualTransaction);
        const matchesProjectedFilters = this.matchesProjectedTransactionFilters(virtualTransaction, {
          types,
          status,
          accountId,
          categoryIds: effectiveCategoryIds,
          search: normalizedSearch
        });

        if (isCreditCardVirtual) {
          if (shouldSummarizeCreditCardInvoices) {
            allProjectedCreditCardVirtuals.push(virtualTransaction);

            if (matchesProjectedFilters) {
              matchingProjectedCreditCardVirtuals.push(virtualTransaction);
            }
          } else if (includeCreditCardTransactions && matchesProjectedFilters) {
            virtualTransactions.push(virtualTransaction);
          }
        } else if (matchesProjectedFilters) {
          virtualTransactions.push(virtualTransaction);
        }
      }
    }

    return buildResult({
      virtualTransactions,
      allProjectedCreditCardVirtuals,
      matchingProjectedCreditCardVirtuals,
      includeProjected: true
    });
  }

  private static async buildCreditCardInvoiceSummaryRows(params: {
    companyId: number;
    startDate: Date;
    endDate: Date;
    dateField: CreditCardInvoiceSummaryDateField;
    includeProjected: boolean;
    status?: TransactionStatus;
    accountId?: number;
    categoryIds?: number[];
    search?: string;
    accessibleAccountIds?: number[];
    projectedTransactions: any[];
    matchingProjectedTransactions: any[];
  }): Promise<CreditCardInvoiceSummaryRow[]> {
    const {
      companyId,
      startDate,
      endDate,
      dateField,
      includeProjected,
      status,
      accountId,
      categoryIds,
      search,
      accessibleAccountIds,
      projectedTransactions,
      matchingProjectedTransactions
    } = params;

    if (status === TransactionStatus.CANCELED) {
      return [];
    }

    if (accessibleAccountIds && accessibleAccountIds.length === 0) {
      return [];
    }

    const accountWhere: Prisma.FinancialAccountWhereInput = {
      companyId,
      type: AccountType.CREDIT_CARD,
      ...(accessibleAccountIds ? { id: { in: accessibleAccountIds } } : {})
    };

    const invoiceDateWhere =
      dateField === 'dueDate'
        ? { dueDate: { gte: startDate, lte: endDate } }
        : { closingDate: { gte: startDate, lte: endDate } };

    const normalizedSearch = search?.toLowerCase() ?? '';
    const hasCategoryIdsFilter = Boolean(categoryIds && categoryIds.length > 0);
    const hasItemLevelFilters = hasCategoryIdsFilter || Boolean(normalizedSearch);

    const [realInvoices, matchingRealTransactions] = await Promise.all([
      prisma.creditCardInvoice.findMany({
        where: {
          ...invoiceDateWhere,
          ...(accountId ? { accountId } : {}),
          account: accountWhere
        },
        include: {
          account: {
            select: {
              id: true,
              name: true,
              type: true
            }
          },
          paymentTransaction: {
            select: {
              status: true,
              effectiveDate: true,
              date: true
            }
          }
        }
      }),
      hasItemLevelFilters
        ? prisma.financialTransaction.findMany({
            where: {
              companyId,
              OR: [
                { type: TransactionType.EXPENSE },
                {
                  type: TransactionType.INCOME,
                  creditCardCreditKind: { not: null }
                }
              ],
              creditCardInvoiceId: { not: null },
              ...(hasCategoryIdsFilter
                ? {
                    categoryId: {
                      in: categoryIds
                    }
                  }
                : {}),
              ...(normalizedSearch
                ? {
                    OR: [
                      { description: { contains: normalizedSearch, mode: 'insensitive' } },
                      { notes: { contains: normalizedSearch, mode: 'insensitive' } }
                    ]
                  }
                : {}),
              creditCardInvoice: {
                is: {
                  ...invoiceDateWhere,
                  ...(accountId ? { accountId } : {}),
                  account: accountWhere
                }
              }
            },
            select: {
              creditCardInvoiceId: true,
              amount: true,
              creditCardCreditKind: true
            }
          })
        : Promise.resolve([])
    ]);

    const matchingRealInvoiceAmounts = new Map<number, Prisma.Decimal>();
    for (const transaction of matchingRealTransactions) {
      if (typeof transaction.creditCardInvoiceId !== 'number') {
        continue;
      }

      matchingRealInvoiceAmounts.set(
        transaction.creditCardInvoiceId,
        (matchingRealInvoiceAmounts.get(transaction.creditCardInvoiceId) ?? new Prisma.Decimal(0)).plus(
          getCreditCardInvoiceSignedAmount(transaction)
        )
      );
    }

    const matchingRealInvoiceIds = new Set(
      matchingRealTransactions
        .map((transaction) => transaction.creditCardInvoiceId)
        .filter((invoiceId): invoiceId is number => typeof invoiceId === 'number')
    );
    const projectedGroups: Map<string, CreditCardProjectedInvoiceSummaryGroup> = includeProjected
      ? this.groupProjectedCreditCardInvoiceSummaries(projectedTransactions)
      : new Map<string, CreditCardProjectedInvoiceSummaryGroup>();
    const matchingProjectedGroups: Map<string, CreditCardProjectedInvoiceSummaryGroup> = includeProjected
      ? this.groupProjectedCreditCardInvoiceSummaries(matchingProjectedTransactions)
      : new Map<string, CreditCardProjectedInvoiceSummaryGroup>();
    const matchingProjectedKeys = new Set(matchingProjectedGroups.keys());
    const rows: CreditCardInvoiceSummaryRow[] = [];
    const emittedKeys = new Set<string>();

    for (const invoice of realInvoices) {
      const summaryKey = this.buildCreditCardInvoiceSummaryKey(
        invoice.accountId,
        invoice.referenceYear,
        invoice.referenceMonth
      );

      if (invoice.status === CreditCardInvoiceStatus.PAID) {
        emittedKeys.add(summaryKey);
        continue;
      }

      const projectedGroup = projectedGroups.get(summaryKey);
      const summaryDescription = this.buildCreditCardInvoiceSummaryDescription(
        invoice.account.name,
        invoice.referenceYear,
        invoice.referenceMonth
      );
      const matchesSummarySearch =
        !hasCategoryIdsFilter &&
        !!normalizedSearch &&
        summaryDescription.toLowerCase().includes(normalizedSearch);

      if (
        hasItemLevelFilters &&
        !matchingRealInvoiceIds.has(invoice.id) &&
        !matchingProjectedKeys.has(summaryKey) &&
        !matchesSummarySearch
      ) {
        continue;
      }

      if (!this.matchesCreditCardInvoiceSummaryStatus(status, invoice.status)) {
        continue;
      }

      const filteredProjectedGroup = matchingProjectedGroups.get(summaryKey);
      const effectiveProjectedGroup = hasItemLevelFilters
        ? filteredProjectedGroup ?? (matchesSummarySearch ? projectedGroup : undefined)
        : projectedGroup;
      const realItemsSubtotal = hasItemLevelFilters
        ? matchingRealInvoiceAmounts.get(invoice.id) ??
          (matchesSummarySearch ? invoice.totalAmount : new Prisma.Decimal(0))
        : invoice.totalAmount;

      rows.push(
        this.buildCreditCardInvoiceSummaryRow({
          summaryKey,
          account: invoice.account,
          referenceYear: invoice.referenceYear,
          referenceMonth: invoice.referenceMonth,
          closingDate: invoice.closingDate,
          dueDate: invoice.dueDate,
          invoiceStatus: invoice.status,
          settledAt: this.resolveCreditCardInvoiceSummaryEffectiveDate(invoice),
          realInvoiceId: invoice.id,
          realItemsSubtotal,
          projectedGroup: effectiveProjectedGroup,
          isProjected: false
        })
      );
      emittedKeys.add(summaryKey);
    }

    if (!includeProjected) {
      return rows;
    }

    for (const [summaryKey, projectedGroup] of projectedGroups.entries()) {
      if (emittedKeys.has(summaryKey)) {
        continue;
      }

      const summaryDescription = this.buildCreditCardInvoiceSummaryDescription(
        projectedGroup.account.name,
        projectedGroup.referenceYear,
        projectedGroup.referenceMonth
      );
      const matchesSummarySearch =
        !hasCategoryIdsFilter &&
        !!normalizedSearch &&
        summaryDescription.toLowerCase().includes(normalizedSearch);

      if (hasItemLevelFilters && !matchingProjectedKeys.has(summaryKey) && !matchesSummarySearch) {
        continue;
      }

      if (!this.matchesCreditCardInvoiceSummaryStatus(status, projectedGroup.invoiceStatus)) {
        continue;
      }

      const effectiveProjectedGroup = hasItemLevelFilters
        ? matchingProjectedGroups.get(summaryKey) ?? (matchesSummarySearch ? projectedGroup : undefined)
        : projectedGroup;

      rows.push(
        this.buildCreditCardInvoiceSummaryRow({
          summaryKey,
          account: projectedGroup.account,
          referenceYear: projectedGroup.referenceYear,
          referenceMonth: projectedGroup.referenceMonth,
          closingDate: projectedGroup.closingDate,
          dueDate: projectedGroup.dueDate,
          invoiceStatus: projectedGroup.invoiceStatus,
          settledAt: null,
          realInvoiceId: null,
          realItemsSubtotal: new Prisma.Decimal(0),
          projectedGroup: effectiveProjectedGroup,
          isProjected: true
        })
      );
    }

    return rows;
  }

  private static buildCreditCardInvoiceSummaryKey(
    accountId: number,
    referenceYear: number,
    referenceMonth: number
  ): string {
    return `${accountId}:${referenceYear}-${String(referenceMonth).padStart(2, '0')}`;
  }

  private static buildCreditCardInvoiceSummaryDescription(
    accountName: string,
    referenceYear: number,
    referenceMonth: number
  ): string {
    return `Fatura ${accountName} ${String(referenceMonth).padStart(2, '0')}/${referenceYear}`;
  }

  private static buildCreditCardInvoiceNavigation(params: {
    accountId: number;
    realInvoiceId?: number | null;
    referenceYear: number;
    referenceMonth: number;
  }): CreditCardInvoiceNavigation {
    return {
      accountId: params.accountId,
      invoiceKey: params.realInvoiceId
        ? `invoice:${params.realInvoiceId}`
        : `projection:${String(params.referenceYear)}-${String(params.referenceMonth).padStart(2, '0')}`
    };
  }

  private static groupProjectedCreditCardInvoiceSummaries(
    projectedTransactions: any[]
  ): Map<string, CreditCardProjectedInvoiceSummaryGroup> {
    const grouped = new Map<string, CreditCardProjectedInvoiceSummaryGroup>();

    for (const transaction of projectedTransactions) {
      const account = transaction.fromAccount;
      const invoice = transaction.creditCardInvoice;

      if (!account?.id || !invoice?.referenceYear || !invoice?.referenceMonth || !invoice?.dueDate) {
        continue;
      }

      const summaryKey = this.buildCreditCardInvoiceSummaryKey(
        account.id,
        invoice.referenceYear,
        invoice.referenceMonth
      );

      const current = grouped.get(summaryKey);
      const amount = parseDecimal(transaction.amount);
      const closingDate = new Date(transaction.date);
      const dueDate = new Date(invoice.dueDate);

      if (current) {
        current.fixedSubtotal = current.fixedSubtotal.plus(amount);
        continue;
      }

      grouped.set(summaryKey, {
        account: {
          id: account.id,
          name: account.name,
          type: account.type
        },
        referenceYear: invoice.referenceYear,
        referenceMonth: invoice.referenceMonth,
        closingDate,
        dueDate,
        invoiceStatus: invoice.status,
        fixedSubtotal: amount,
        hasProjectedTransactions: true
      });
    }

    return grouped;
  }

  private static matchesCreditCardInvoiceSummaryStatus(
    requestedStatus: TransactionStatus | undefined,
    invoiceStatus: CreditCardInvoiceStatus
  ): boolean {
    if (!requestedStatus) {
      return true;
    }

    if (requestedStatus === TransactionStatus.CANCELED) {
      return false;
    }

    const summaryStatus = invoiceStatus === CreditCardInvoiceStatus.PAID
      ? TransactionStatus.COMPLETED
      : TransactionStatus.PENDING;

    return requestedStatus === summaryStatus;
  }

  private static resolveCreditCardInvoiceSummaryEffectiveDate(invoice: {
    paymentTransaction?: {
      effectiveDate?: Date | null;
      date?: Date | null;
    } | null;
    settledAt?: Date | null;
  }): Date | null {
    return invoice.paymentTransaction?.effectiveDate ||
      invoice.paymentTransaction?.date ||
      invoice.settledAt ||
      null;
  }

  private static buildCreditCardInvoiceSummaryRow(params: {
    summaryKey: string;
    account: {
      id: number;
      name: string;
      type: string;
    };
    referenceYear: number;
    referenceMonth: number;
    closingDate: Date;
    dueDate: Date;
    invoiceStatus: CreditCardInvoiceStatus;
    settledAt: Date | null;
    realInvoiceId: number | null;
    realItemsSubtotal: Prisma.Decimal | number | string;
    projectedGroup?: {
      fixedSubtotal: Prisma.Decimal;
      hasProjectedTransactions: boolean;
    };
    isProjected: boolean;
  }): CreditCardInvoiceSummaryRow {
    const realItemsSubtotal = parseDecimal(params.realItemsSubtotal);
    const fixedSubtotal = params.projectedGroup?.fixedSubtotal ?? new Prisma.Decimal(0);
    const totalAmount = realItemsSubtotal.plus(fixedSubtotal);
    const status = params.invoiceStatus === CreditCardInvoiceStatus.PAID
      ? TransactionStatus.COMPLETED
      : TransactionStatus.PENDING;

    return {
      id: params.realInvoiceId,
      description: this.buildCreditCardInvoiceSummaryDescription(
        params.account.name,
        params.referenceYear,
        params.referenceMonth
      ),
      amount: totalAmount.toString(),
      date: params.closingDate,
      dueDate: params.dueDate,
      effectiveDate: params.settledAt,
      type: TransactionType.EXPENSE,
      status,
      notes: null,
      fromAccount: params.account,
      toAccount: null,
      category: null,
      tags: [],
      createdByUser: { id: 0, name: 'Sistema' },
      createdAt: params.dueDate,
      installmentNumber: null,
      totalInstallments: null,
      purchaseGroupId: null,
      creditCardInvoice: {
        ...(params.realInvoiceId ? { id: params.realInvoiceId } : {}),
        referenceYear: params.referenceYear,
        referenceMonth: params.referenceMonth,
        dueDate: params.dueDate,
        status: params.invoiceStatus
      },
      isVirtual: false,
      virtualKey: undefined,
      fixedTemplateId: null,
      isFixed: false,
      isProjected: params.isProjected,
      hasProjectedTransactions: params.projectedGroup?.hasProjectedTransactions ?? false,
      isCreditCardInvoiceSummary: true,
      invoiceNavigation: this.buildCreditCardInvoiceNavigation({
        accountId: params.account.id,
        realInvoiceId: params.realInvoiceId,
        referenceYear: params.referenceYear,
        referenceMonth: params.referenceMonth
      }),
      itemsSubtotal: realItemsSubtotal.toString(),
      fixedSubtotal: fixedSubtotal.toString()
    };
  }

  private static buildTransactionListSummary(transactions: Array<{
    type?: TransactionType;
    entryKind?: FinancialTransactionEntryKind;
    amount?: Prisma.Decimal | string | number | null;
    isCreditCardInvoicePayment?: boolean | null;
  }>): TransactionListSummary {
    let incomeTotal = new Prisma.Decimal(0);
    let expenseTotal = new Prisma.Decimal(0);

    for (const transaction of transactions) {
      const summaryType = this.resolveEconomicSummaryType(transaction);
      if (!summaryType) {
        continue;
      }

      const amount = this.parseTransactionListSummaryAmount(transaction.amount);

      if (summaryType === TransactionType.INCOME) {
        incomeTotal = incomeTotal.plus(amount);
      } else {
        expenseTotal = expenseTotal.plus(amount);
      }
    }

    return {
      incomeTotal: incomeTotal.toString(),
      expenseTotal: expenseTotal.toString()
    };
  }

  private static resolveEconomicSummaryType(transaction: {
    type?: TransactionType;
    entryKind?: FinancialTransactionEntryKind;
    isCreditCardInvoicePayment?: boolean | null;
  }): TransactionType | null {
    if (transaction.entryKind === FinancialTransactionEntryKind.BALANCE_ADJUSTMENT) {
      return null;
    }

    if (transaction.type === TransactionType.INCOME || transaction.type === TransactionType.EXPENSE) {
      return transaction.type;
    }

    if (
      transaction.type === TransactionType.TRANSFER &&
      transaction.isCreditCardInvoicePayment
    ) {
      return TransactionType.EXPENSE;
    }

    return null;
  }

  private static parseTransactionListSummaryAmount(
    value: Prisma.Decimal | string | number | null | undefined
  ): Prisma.Decimal {
    if (value === null || value === undefined) {
      return new Prisma.Decimal(0);
    }

    if (value instanceof Prisma.Decimal) {
      return value;
    }

    if (typeof value === 'number') {
      return new Prisma.Decimal(value);
    }

    const compactValue = value.trim().replace(/[^\d,.-]/g, '');

    if (!compactValue) {
      return new Prisma.Decimal(0);
    }

    const hasComma = compactValue.includes(',');
    const hasDot = compactValue.includes('.');
    let normalizedValue = compactValue;

    if (hasComma && hasDot) {
      normalizedValue = compactValue.lastIndexOf(',') > compactValue.lastIndexOf('.')
        ? compactValue.replace(/\./g, '').replace(',', '.')
        : compactValue.replace(/,/g, '');
    } else if (hasComma) {
      normalizedValue = compactValue.replace(',', '.');
    }

    return new Prisma.Decimal(normalizedValue);
  }

  private static sortTransactionsForList(transactions: any[]): any[] {
    return [...transactions].sort((a, b) => {
      const aDateValue = new Date(a?.dueDate || a?.date || 0).getTime();
      const bDateValue = new Date(b?.dueDate || b?.date || 0).getTime();

      if (aDateValue !== bDateValue) {
        return bDateValue - aDateValue;
      }

      const aCreated = new Date(a?.createdAt || a?.date || 0).getTime();
      const bCreated = new Date(b?.createdAt || b?.date || 0).getTime();

      if (aCreated !== bCreated) {
        return bCreated - aCreated;
      }

      const aVirtual = a?.isVirtual ? 1 : 0;
      const bVirtual = b?.isVirtual ? 1 : 0;

      if (aVirtual !== bVirtual) {
        return aVirtual - bVirtual;
      }

      const aId = typeof a?.id === 'number' ? a.id : 0;
      const bId = typeof b?.id === 'number' ? b.id : 0;
      return bId - aId;
    });
  }

  private static buildListDateWhere(
    dateField: TransactionListDateField,
    startDate: Date,
    endDate: Date
  ): Prisma.FinancialTransactionWhereInput {
    switch (dateField) {
      case 'dueDate':
        return { dueDate: { gte: startDate, lte: endDate } };
      case 'effectiveDate':
        return { effectiveDate: { gte: startDate, lte: endDate } };
      case 'createdAt':
        return { createdAt: { gte: startDate, lte: endDate } };
      case 'date':
      default:
        return { date: { gte: startDate, lte: endDate } };
    }
  }

  private static isCreditCardRelatedTransactionForList(transaction: {
    creditCardInvoiceId?: number | null;
    creditCardInvoice?: {
      id?: number | null;
      referenceYear?: number;
      referenceMonth?: number;
      dueDate?: Date | string | null;
      status?: string | null;
    } | null;
  }): boolean {
    if (transaction.creditCardInvoiceId || transaction.creditCardInvoice) {
      return true;
    }

    return false;
  }

  private static isUnsupportedFixedCreditCardTemplate(template: {
    type?: TransactionType;
    toAccount?: { type?: string | null } | null;
  }): boolean {
    return (
      template.type === TransactionType.INCOME &&
      template.toAccount?.type === AccountType.CREDIT_CARD
    );
  }

  private static buildProjectedVirtualTransaction(template: any, occurrenceDate: Date) {
    const isCreditCardFixedExpense =
      template.type === TransactionType.EXPENSE &&
      template.fromAccount?.type === AccountType.CREDIT_CARD &&
      template.fromAccount?.statementClosingDay &&
      template.fromAccount?.statementDueDay;

    const invoiceReference = isCreditCardFixedExpense
      ? resolveCreditCardInvoiceReference(
          occurrenceDate,
          template.fromAccount.statementClosingDay,
          template.fromAccount.statementDueDay
        )
      : null;

    return {
      id: null,
      description: template.description,
      amount: template.amount,
      date: occurrenceDate,
      dueDate: invoiceReference?.dueDate ?? occurrenceDate,
      effectiveDate: null,
      type: template.type,
      status: TransactionStatus.PENDING,
      notes: template.notes,
      fromAccountId: template.fromAccountId,
      toAccountId: template.toAccountId,
      categoryId: template.categoryId,
      recurringTransactionId: template.id,
      occurrenceKey: buildOccurrenceKeyValue(template.id, occurrenceDate),
      installmentNumber: null,
      totalInstallments: null,
      tags: [],
      category: template.category,
      fromAccount: template.fromAccount,
      toAccount: template.toAccount,
      creditCardInvoice: invoiceReference
        ? {
            referenceYear: invoiceReference.referenceYear,
            referenceMonth: invoiceReference.referenceMonth,
            dueDate: invoiceReference.dueDate,
            status: resolveCreditCardInvoiceStatus(invoiceReference.closingDate, false),
            settlementType: null
          }
        : null,
      createdByUser: { id: template.createdBy, name: 'Template Fixa' },
      createdAt: occurrenceDate,
      updatedAt: occurrenceDate,
      archivedAt: null,
      archivedBy: null,
      isArchived: false,
      isVirtual: true,
      virtualKey: buildOccurrenceKeyValue(template.id, occurrenceDate),
      fixedTemplateId: template.id,
      isFixed: true
    };
  }

  private static getProjectedDateField(
    dateField: TransactionListDateField
  ): Extract<TransactionListDateField, 'dueDate' | 'date'> | null {
    if (dateField === 'dueDate' || dateField === 'date') {
      return dateField;
    }

    return null;
  }

  private static startOfDay(date: Date): Date {
    const normalizedDate = new Date(date);
    normalizedDate.setHours(0, 0, 0, 0);
    return normalizedDate;
  }

  private static endOfDay(date: Date): Date {
    const normalizedDate = new Date(date);
    normalizedDate.setHours(23, 59, 59, 999);
    return normalizedDate;
  }

  private static matchesProjectedTransactionFilters(
    transaction: {
      description?: string;
      notes?: string | null;
      type: TransactionType;
      status: TransactionStatus;
      fromAccountId?: number | null;
      toAccountId?: number | null;
      categoryId?: number | null;
    },
    filters: {
      types?: TransactionType[];
      status?: TransactionStatus;
      accountId?: number;
      categoryIds?: number[];
      search?: string;
    }
  ): boolean {
    if (filters.types && !filters.types.includes(transaction.type)) {
      return false;
    }

    if (filters.status && transaction.status !== filters.status) {
      return false;
    }

    if (
      filters.categoryIds &&
      filters.categoryIds.length > 0 &&
      !filters.categoryIds.includes(transaction.categoryId ?? -1)
    ) {
      return false;
    }

    if (filters.accountId) {
      const matchesAccount =
        transaction.fromAccountId === filters.accountId ||
        transaction.toAccountId === filters.accountId;

      if (!matchesAccount) {
        return false;
      }
    }

    if (filters.search) {
      const haystack = `${transaction.description ?? ''} ${transaction.notes ?? ''}`.toLowerCase();
      if (!haystack.includes(filters.search.toLowerCase())) {
        return false;
      }
    }

    return true;
  }

  static async getTransactionById(id: number): Promise<any | null> {
    const transaction = await prisma.financialTransaction.findUnique({
      where: { id },
      include: {
        category: true,
        fromAccount: true,
        toAccount: true,
        creditCardInvoice: {
          include: {
            paymentTransaction: {
              select: {
                id: true,
                status: true
              }
            }
          }
        },
        tags: true,
        installmentPlan: true,
        createdByUser: { select: { id: true, name: true, email: true } }
      }
    });

    if (!transaction) {
      return null;
    }

    if (transaction.installmentPlanId) {
      const installmentPlanTransactions = await prisma.financialTransaction.findMany({
        where: {
          installmentPlanId: transaction.installmentPlanId,
          companyId: transaction.companyId
        },
        select: {
          id: true,
          description: true,
          amount: true,
          installmentNumber: true,
          totalInstallments: true,
          dueDate: true,
          effectiveDate: true,
          scheduledDate: true,
          status: true,
          archivedAt: true
        },
        orderBy: [
          { installmentNumber: 'asc' },
          { id: 'asc' }
        ]
      });

      return {
        ...transaction,
        installmentPlanTransactions
      };
    }

    if (!transaction.purchaseGroupId) {
      return transaction;
    }

    const purchaseGroupTransactions = await prisma.financialTransaction.findMany({
      where: {
        purchaseGroupId: transaction.purchaseGroupId
      },
      select: {
        id: true,
        description: true,
        amount: true,
        installmentNumber: true,
        totalInstallments: true,
        dueDate: true,
        scheduledDate: true,
        status: true,
        isExternalCreditCardSettlement: true,
        creditCardInvoice: {
          select: {
            id: true,
            referenceYear: true,
            referenceMonth: true,
            dueDate: true,
            status: true,
            paymentTransactionId: true,
            settlementType: true
          }
        }
      },
      orderBy: [
        { installmentNumber: 'asc' },
        { id: 'asc' }
      ]
    });

    return {
      ...transaction,
      purchaseGroupTransactions
    };
  }

  static async listInstallmentPlans(params: {
    companyId: number;
    accessibleAccountIds?: number[];
  }): Promise<InstallmentPlanListItem[]> {
    const accountWhere: Prisma.FinancialTransactionWhereInput = params.accessibleAccountIds
      ? {
          OR: [
            {
              AND: [
                { fromAccountId: null },
                { toAccountId: null }
              ]
            },
            {
              fromAccountId: {
                in: params.accessibleAccountIds
              }
            }
          ]
        }
      : {};

    if (params.accessibleAccountIds && params.accessibleAccountIds.length === 0) {
      return [];
    }

    const plans = await prisma.installmentPlan.findMany({
      where: {
        companyId: params.companyId,
        transactions: {
          some: accountWhere
        }
      },
      include: {
        transactions: {
          where: accountWhere,
          include: {
            fromAccount: {
              select: {
                id: true,
                name: true
              }
            },
            category: {
              select: {
                id: true,
                name: true,
                color: true,
                icon: true
              }
            }
          },
          orderBy: [
            { installmentNumber: 'asc' },
            { id: 'asc' }
          ]
        }
      },
      orderBy: [
        { purchaseDate: 'desc' },
        { createdAt: 'desc' }
      ]
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return plans.map((plan) => {
      const paidInstallments = plan.transactions.filter(
        (transaction) =>
          transaction.status === TransactionStatus.COMPLETED && !transaction.archivedAt
      );
      const pendingInstallments = plan.transactions.filter(
        (transaction) =>
          transaction.status === TransactionStatus.PENDING && !transaction.archivedAt
      );
      const canceledInstallments = plan.transactions.filter(
        (transaction) =>
          transaction.status === TransactionStatus.CANCELED || Boolean(transaction.archivedAt)
      );
      const overdue = pendingInstallments.some((transaction) => {
        if (!transaction.dueDate) {
          return false;
        }

        const dueDate = new Date(transaction.dueDate);
        dueDate.setHours(0, 0, 0, 0);
        return dueDate < today;
      });
      const paidAmount = paidInstallments.reduce(
        (total, transaction) => total.add(transaction.amount),
        new Prisma.Decimal(0)
      );
      const remainingAmount = pendingInstallments.reduce(
        (total, transaction) => total.add(transaction.amount),
        new Prisma.Decimal(0)
      );
      const nextDueDate = pendingInstallments
        .map((transaction) => transaction.dueDate)
        .filter((date): date is Date => Boolean(date))
        .sort((left, right) => left.getTime() - right.getTime())[0] ?? null;
      const lastDueDate = addMonthsClamped(plan.firstDueDate, plan.installmentCount - 1);
      const representative = plan.transactions[0] ?? null;
      const status: InstallmentPlanListItem['status'] = overdue
        ? 'OVERDUE'
        : pendingInstallments.length > 0
          ? 'IN_PROGRESS'
          : paidInstallments.length > 0
            ? 'COMPLETED'
            : 'CANCELED';

      return {
        id: plan.id,
        description: plan.description,
        purchaseDate: plan.purchaseDate,
        firstDueDate: plan.firstDueDate,
        totalAmount: plan.totalAmount.toFixed(2),
        installmentCount: plan.installmentCount,
        paidInstallmentCount: paidInstallments.length,
        pendingInstallmentCount: pendingInstallments.length,
        canceledInstallmentCount: canceledInstallments.length,
        paidAmount: paidAmount.toFixed(2),
        remainingAmount: remainingAmount.toFixed(2),
        nextDueDate,
        lastDueDate,
        status,
        account: representative?.fromAccount ?? null,
        category: representative?.category ?? null,
        installments: plan.transactions.map((transaction) => ({
          id: transaction.id,
          installmentNumber: transaction.installmentNumber ?? 1,
          totalInstallments: transaction.totalInstallments ?? plan.installmentCount,
          amount: transaction.amount.toFixed(2),
          dueDate: transaction.dueDate,
          effectiveDate: transaction.effectiveDate,
          status: transaction.status,
          archivedAt: transaction.archivedAt
        }))
      };
    });
  }

  static async listCreditCardPurchases(params: {
    companyId: number;
    accountIds?: number[];
    categoryIds?: number[];
    page?: number;
    pageSize?: number;
    accessibleAccountIds?: number[];
  }): Promise<{ data: CreditCardPurchaseListItem[]; total: number; pages: number }> {
    const {
      companyId,
      page = 1,
      pageSize = 20,
      accessibleAccountIds
    } = params;

    const hasExplicitAccountIds = Array.isArray(params.accountIds);
    let effectiveAccountIds = hasExplicitAccountIds
      ? Array.from(new Set(params.accountIds || []))
      : undefined;
    const hasExplicitCategoryIds = Array.isArray(params.categoryIds);
    const effectiveCategoryIds = hasExplicitCategoryIds
      ? Array.from(new Set(params.categoryIds || []))
      : undefined;

    if (hasExplicitAccountIds && effectiveAccountIds && effectiveAccountIds.length === 0) {
      return {
        data: [],
        total: 0,
        pages: 1
      };
    }

    if (hasExplicitCategoryIds && effectiveCategoryIds && effectiveCategoryIds.length === 0) {
      return {
        data: [],
        total: 0,
        pages: 1
      };
    }

    if (accessibleAccountIds) {
      if (accessibleAccountIds.length === 0) {
        return {
          data: [],
          total: 0,
          pages: 1
        };
      }

      const accessibleAccountIdSet = new Set(accessibleAccountIds);
      effectiveAccountIds = effectiveAccountIds
        ? effectiveAccountIds.filter((accountId) => accessibleAccountIdSet.has(accountId))
        : accessibleAccountIds;

      if (effectiveAccountIds.length === 0) {
        return {
          data: [],
          total: 0,
          pages: 1
        };
      }
    }

    const cardAccounts = await prisma.financialAccount.findMany({
      where: {
        companyId,
        type: AccountType.CREDIT_CARD,
        ...(effectiveAccountIds
          ? {
              id: {
                in: effectiveAccountIds
              }
            }
          : {})
      },
      select: {
        id: true,
        statementClosingDay: true,
        statementDueDay: true
      }
    });

    const normalizedNow = new Date();
    normalizedNow.setHours(12, 0, 0, 0);

    const accountCycleConfigs = cardAccounts
      .filter(
        (account): account is typeof account & {
          statementClosingDay: number;
          statementDueDay: number;
        } => Boolean(account.statementClosingDay && account.statementDueDay)
      )
      .map((account) => {
        const currentCycleDate = new Date(
          normalizedNow.getFullYear(),
          normalizedNow.getMonth(),
          Math.min(
            account.statementClosingDay,
            new Date(normalizedNow.getFullYear(), normalizedNow.getMonth() + 1, 0).getDate()
          ),
          12,
          0,
          0,
          0
        );
        const currentReference = resolveCreditCardInvoiceReference(
          currentCycleDate,
          account.statementClosingDay,
          account.statementDueDay
        );
        const nextReference = resolveCreditCardInvoiceReference(
          addMonthsClamped(currentCycleDate, 1),
          account.statementClosingDay,
          account.statementDueDay
        );

        return {
          accountId: account.id,
          currentReference,
          nextReference
        };
      });

    if (accountCycleConfigs.length === 0) {
      return {
        data: [],
        total: 0,
        pages: 1
      };
    }

    const currentInvoiceRecords = await prisma.creditCardInvoice.findMany({
      where: {
        OR: accountCycleConfigs.map((config) => ({
          accountId: config.accountId,
          referenceYear: config.currentReference.referenceYear,
          referenceMonth: config.currentReference.referenceMonth
        }))
      },
      select: {
        accountId: true,
        referenceYear: true,
        referenceMonth: true,
        status: true
      }
    });
    const currentInvoiceStatusByReference = new Map(
      currentInvoiceRecords.map((invoice) => [
        `${invoice.accountId}:${invoice.referenceYear}:${invoice.referenceMonth}`,
        invoice.status
      ])
    );

    const activePurchaseWindows = new Map<
      number,
      {
        references: Array<{ referenceYear: number; referenceMonth: number }>;
        dueDates: Date[];
      }
    >();
    for (const config of accountCycleConfigs) {
      const currentReferenceStatus =
        currentInvoiceStatusByReference.get(
          `${config.accountId}:${config.currentReference.referenceYear}:${config.currentReference.referenceMonth}`
        ) ||
        resolveCreditCardInvoiceStatus(config.currentReference.closingDate, false, normalizedNow);
      const references =
        currentReferenceStatus === CreditCardInvoiceStatus.OPEN
          ? [config.currentReference]
          : currentReferenceStatus === CreditCardInvoiceStatus.CLOSED
            ? [config.currentReference, config.nextReference]
            : [config.nextReference];
      const dueDatesMap = new Map<string, Date>();
      const referenceMap = new Map<string, { referenceYear: number; referenceMonth: number }>();

      for (const reference of references) {
        referenceMap.set(
          `${reference.referenceYear}:${reference.referenceMonth}`,
          {
            referenceYear: reference.referenceYear,
            referenceMonth: reference.referenceMonth
          }
        );
        dueDatesMap.set(reference.dueDate.toISOString(), reference.dueDate);
      }

      activePurchaseWindows.set(config.accountId, {
        references: Array.from(referenceMap.values()),
        dueDates: Array.from(dueDatesMap.values())
      });
    }

    if (activePurchaseWindows.size === 0) {
      return {
        data: [],
        total: 0,
        pages: 1
      };
    }

    const activePurchaseClauses: Prisma.FinancialTransactionWhereInput[] = [];

    for (const [accountId, window] of activePurchaseWindows.entries()) {
      if (window.references.length > 0) {
        activePurchaseClauses.push({
          fromAccountId: accountId,
          creditCardInvoice: {
            is: {
              status: {
                not: CreditCardInvoiceStatus.PAID
              },
              OR: window.references.map((reference) => ({
                referenceYear: reference.referenceYear,
                referenceMonth: reference.referenceMonth
              }))
            }
          }
        });
      }

      if (window.dueDates.length > 0) {
        activePurchaseClauses.push({
          fromAccountId: accountId,
          creditCardInvoice: {
            is: null
          },
          dueDate: {
            in: window.dueDates
          }
        });
      }
    }

    if (activePurchaseClauses.length === 0) {
      return {
        data: [],
        total: 0,
        pages: 1
      };
    }

    const select = {
      id: true,
      purchaseGroupId: true,
      importSourceType: true,
      description: true,
      notes: true,
      date: true,
      amount: true,
      installmentNumber: true,
      totalInstallments: true,
      dueDate: true,
      scheduledDate: true,
      status: true,
      fromAccount: {
        select: {
          id: true,
          name: true
        }
      },
      category: {
        select: {
          id: true,
          name: true,
          color: true,
          icon: true
        }
      },
      creditCardInvoice: {
        select: {
          id: true,
          referenceYear: true,
          referenceMonth: true,
          dueDate: true,
          status: true
        }
      }
    };

    const baseWhere: Prisma.FinancialTransactionWhereInput = {
      companyId,
      type: TransactionType.EXPENSE,
      status: {
        not: TransactionStatus.CANCELED
      },
      ...buildOperationalTransactionWhere(),
      fromAccount: {
        is: {
          type: AccountType.CREDIT_CARD
        }
      },
      ...(effectiveAccountIds
        ? {
            fromAccountId: {
              in: effectiveAccountIds
            }
          }
        : {}),
      ...(effectiveCategoryIds
        ? {
            categoryId: {
              in: effectiveCategoryIds
            }
          }
        : {})
    };

    const activeTransactionsRaw = (await prisma.financialTransaction.findMany({
      where: {
        AND: [
          baseWhere,
          {
            OR: activePurchaseClauses
          }
        ]
      },
      select,
      orderBy: [
        { date: 'desc' },
        { id: 'desc' }
      ]
    })) as CreditCardPurchaseBaseTransaction[];

    const activeTransactionsByPurchaseGroup = new Map<string, CreditCardPurchaseBaseTransaction[]>();
    const activeSingles: CreditCardPurchaseBaseTransaction[] = [];

    for (const transaction of activeTransactionsRaw) {
      if (!transaction.purchaseGroupId) {
        activeSingles.push(transaction);
        continue;
      }

      const items = activeTransactionsByPurchaseGroup.get(transaction.purchaseGroupId) || [];
      items.push(transaction);
      activeTransactionsByPurchaseGroup.set(transaction.purchaseGroupId, items);
    }

    const candidateEntries: Array<{
      groupKey: string;
      representativeTransaction: CreditCardPurchaseBaseTransaction;
    }> = [];

    for (const [purchaseGroupId, transactions] of activeTransactionsByPurchaseGroup.entries()) {
      const representativeTransaction = [...transactions].sort((left, right) => {
        const leftInstallment = left.installmentNumber ?? Number.MAX_SAFE_INTEGER;
        const rightInstallment = right.installmentNumber ?? Number.MAX_SAFE_INTEGER;

        if (leftInstallment !== rightInstallment) {
          return leftInstallment - rightInstallment;
        }

        return left.id - right.id;
      })[0];

      candidateEntries.push({
        groupKey: purchaseGroupId,
        representativeTransaction
      });
    }

    for (const transaction of activeSingles) {
      candidateEntries.push({
        groupKey: `single:${transaction.id}`,
        representativeTransaction: transaction
      });
    }

    candidateEntries.sort((left, right) => {
      const dateDifference =
        right.representativeTransaction.date.getTime() - left.representativeTransaction.date.getTime();

      if (dateDifference !== 0) {
        return dateDifference;
      }

      return right.representativeTransaction.id - left.representativeTransaction.id;
    });

    const total = candidateEntries.length;
    const pages = Math.ceil(total / pageSize) || 1;
    const offset = (page - 1) * pageSize;
    const pagedCandidates = candidateEntries.slice(offset, offset + pageSize);

    if (pagedCandidates.length === 0) {
      return {
        data: [],
        total,
        pages
      };
    }

    const groupedPurchaseIds = Array.from(
      new Set(
        pagedCandidates
          .map((entry) => entry.representativeTransaction.purchaseGroupId)
          .filter((purchaseGroupId): purchaseGroupId is string => Boolean(purchaseGroupId))
      )
    );

    const groupedInstallments = groupedPurchaseIds.length > 0
      ? (await prisma.financialTransaction.findMany({
          where: {
            companyId,
            purchaseGroupId: {
              in: groupedPurchaseIds
            },
            status: {
              not: TransactionStatus.CANCELED
            },
            ...buildOperationalTransactionWhere()
          },
          select,
          orderBy: [
            { purchaseGroupId: 'asc' },
            { installmentNumber: 'asc' },
            { id: 'asc' }
          ]
        })) as CreditCardPurchaseBaseTransaction[]
      : [];

    const installmentsByPurchaseGroup = new Map<string, CreditCardPurchaseBaseTransaction[]>();

    for (const installment of groupedInstallments) {
      if (!installment.purchaseGroupId) {
        continue;
      }

      const items = installmentsByPurchaseGroup.get(installment.purchaseGroupId) || [];
      items.push(installment);
      installmentsByPurchaseGroup.set(installment.purchaseGroupId, items);
    }

    const data = pagedCandidates.map(({ groupKey, representativeTransaction }) => {
      const transaction = representativeTransaction;
      const installmentSource = transaction.purchaseGroupId
        ? installmentsByPurchaseGroup.get(transaction.purchaseGroupId) || [transaction]
        : [transaction];
      const installments = installmentSource.map((item) => ({
        id: item.id,
        installmentNumber: item.installmentNumber ?? 1,
        totalInstallments: item.totalInstallments ?? installmentSource.length,
        amount: item.amount.toString(),
        dueDate: item.dueDate,
        scheduledDate: item.scheduledDate,
        status: item.status,
        creditCardInvoice: item.creditCardInvoice
          ? {
              id: item.creditCardInvoice.id,
              referenceYear: item.creditCardInvoice.referenceYear,
              referenceMonth: item.creditCardInvoice.referenceMonth,
              dueDate: item.creditCardInvoice.dueDate,
              status: item.creditCardInvoice.status
            }
          : null
      }));
      const totalAmount = installments.reduce(
        (sum, item) => sum.plus(this.parseTransactionListSummaryAmount(item.amount)),
        new Prisma.Decimal(0)
      );

      return {
        groupKey,
        purchaseGroupId: transaction.purchaseGroupId,
        representativeTransactionId: transaction.id,
        description: transaction.description,
        notes: transaction.notes || '',
        purchaseDate: transaction.date,
        installmentAmount: installments[0]?.amount || transaction.amount.toString(),
        totalAmount: totalAmount.toString(),
        installmentCount: installments.length,
        isIndividualInstallment: transaction.importSourceType === 'OPEN_FINANCE'
          && installments.length === 1 && installments[0].totalInstallments > 1,
        card: {
          id: transaction.fromAccount.id,
          name: transaction.fromAccount.name
        },
        category: transaction.category
          ? {
              id: transaction.category.id,
              name: transaction.category.name,
              color: transaction.category.color,
              icon: transaction.category.icon
            }
          : null,
        installments
      };
    });

    return {
      data,
      total,
      pages
    };
  }

  static async getFinancialSummary(
    companyId: number,
    startDate: Date,
    endDate: Date,
    accessibleAccountIds?: number[] // âœ… NOVO PARÃ‚METRO OPCIONAL
  ): Promise<{
    income: number;
    expense: number;
    balance: number;
    accounts: { id: number; name: string; balance: any; type: string }[];
    topCategories: { id: number; name: string; amount: number; color: string }[];
  }> {
    // CACHE: Try to get from cache first (se nÃ£o houver filtro de contas especÃ­ficas)
    let cacheKey: string | null = null;
    if (!accessibleAccountIds || accessibleAccountIds.length === 0) {
      cacheKey = cacheService.getDashboardKey(
        companyId,
        startDate.toISOString(),
        endDate.toISOString()
      );
      
      const cached = await cacheService.get<{
        income: number;
        expense: number;
        balance: number;
        accounts: { id: number; name: string; balance: any; type: string }[];
        topCategories: { id: number; name: string; amount: number; color: string }[];
      }>(cacheKey);

      if (cached) {
        logger.debug('Financial summary served from cache', { companyId, cacheKey });
        return cached;
      }
    }

    // âœ… FILTRAR CONTAS POR PERMISSÃ•ES
    const accountWhere: any = { 
      companyId, 
      isActive: true,
      type: { not: AccountType.CREDIT_CARD },
      purpose: FinancialAccountPurpose.GENERAL
    };
    
    if (accessibleAccountIds && accessibleAccountIds.length > 0) {
      accountWhere.id = { in: accessibleAccountIds };
    }

    const accounts = await prisma.financialAccount.findMany({
      where: accountWhere,
      select: { id: true, name: true, balance: true, type: true }
    });

    // âœ… FILTRAR TRANSAÃ‡Ã•ES POR CONTAS ACESSÃVEIS
    const transactionWhere: Prisma.FinancialTransactionWhereInput = {
      companyId,
      status: 'COMPLETED',
      date: { gte: startDate, lte: endDate }
    };

    if (accessibleAccountIds && accessibleAccountIds.length > 0) {
      transactionWhere.OR = [
        { fromAccountId: { in: accessibleAccountIds } },
        { toAccountId: { in: accessibleAccountIds } }
      ];
    }

    const operationalTransactionWhere = buildOperationalTransactionWhere();

    const [incomeAggregate, expenseAggregate, creditCardCreditAggregate] = await Promise.all([
      prisma.financialTransaction.aggregate({
        where: {
          ...transactionWhere,
          type: 'INCOME',
          creditCardCreditKind: null,
          ...operationalTransactionWhere
        },
        _sum: { amount: true }
      }),
      prisma.financialTransaction.aggregate({
        where: {
          ...transactionWhere,
          type: 'EXPENSE',
          ...operationalTransactionWhere
        },
        _sum: { amount: true }
      }),
      prisma.financialTransaction.aggregate({
        where: {
          ...transactionWhere,
          type: 'INCOME',
          creditCardCreditKind: { not: null },
          ...operationalTransactionWhere
        },
        _sum: { amount: true }
      })
    ]);

    const topExpenseCategories = await prisma.financialTransaction.groupBy({
      by: ['categoryId'],
      where: {
        ...transactionWhere,
        type: 'EXPENSE',
        ...operationalTransactionWhere,
        categoryId: { not: null }
      },
      _sum: { amount: true },
      orderBy: { _sum: { amount: 'desc' } },
      take: 5
    });

    const categoryIds = topExpenseCategories
      .map(c => c.categoryId)
      .filter(id => id !== null) as number[];

    const categories = await prisma.financialCategory.findMany({
      where: { id: { in: categoryIds } },
      select: { id: true, name: true, color: true }
    });

    const topCategories = topExpenseCategories
      .filter(c => c.categoryId !== null)
      .map(c => {
        const category = categories.find(cat => cat.id === c.categoryId);
        return {
          id: c.categoryId as number,
          name: category?.name || 'Sem categoria',
          amount: Number(c._sum.amount),
          color: category?.color || '#CCCCCC'
        };
      });

    const income = Number(incomeAggregate._sum.amount || 0);
    const expense = Number(expenseAggregate._sum.amount || 0) -
      Number(creditCardCreditAggregate._sum.amount || 0);

    const balance = income - expense;

    const result = {
      income,
      expense,
      balance,
      accounts,
      topCategories
    };

    // CACHE: Store for 10 minutes (apenas se nÃ£o houver filtro especÃ­fico)
    if (cacheKey) {
      await cacheService.set(cacheKey, result, 600);
      logger.info('Financial summary cached', { companyId, cacheKey });
    }
    
    return result;
  }

  /**
   * CRITICAL: Invalidate caches after financial operations
   */
  private static async invalidateFinancialCaches(companyId: number, accountIds: number[]): Promise<void> {
    // Invalidate dashboard cache
    await cacheService.invalidatePattern(`dashboard:${companyId}:*`);
    
    // Invalidate account balance caches
    for (const accountId of accountIds) {
      await cacheService.del(cacheService.getAccountBalanceKey(accountId));
    }
    
    // Invalidate transaction list caches
    await cacheService.invalidatePattern(`transactions:${companyId}:*`);
    
    logger.debug('Financial caches invalidated', { companyId, accountIds });
  }

  /**
   * Busca sugestÃµes de autocomplete para descriÃ§Ãµes de transaÃ§Ãµes
   * Filtrado por tipo de transaÃ§Ã£o para melhor relevÃ¢ncia e performance
   */
  static async getDescriptionSuggestions(
    companyId: number, 
    query: string, 
    transactionType: TransactionType, // âœ… NOVO PARÃ‚METRO
    limit: number = 10
  ): Promise<Array<{ description: string; frequency: number; categoryId: number | null; categoryName: string | null }>> {
    
    // ValidaÃ§Ã£o de entrada
    if (!query || query.trim().length < 3) {
      return [];
    }

    const normalizedQuery = query.trim();
    
    try {
      // âœ… BUSCAR DESCRIÃ‡Ã•ES FILTRADAS POR TIPO E FREQUÃŠNCIA
      const suggestions = await getDescriptionFrequencies(companyId, transactionType, {
        description: { contains: normalizedQuery, mode: 'insensitive' }
      }, limit);

      const categoryIds = suggestions
        .map((item) => item.categoryId)
        .filter((categoryId): categoryId is number => categoryId !== null);

      const categories = categoryIds.length > 0
        ? await prisma.financialCategory.findMany({
            where: {
              companyId,
              id: { in: categoryIds }
            },
            select: {
              id: true,
              name: true
            }
          })
        : [];
      const categoriesById = new Map(categories.map((category) => [category.id, category.name]));

      // Mapear resultado para formato esperado
      const formattedSuggestions = suggestions
        .filter(item => item.description) // Garantir que descriÃ§Ã£o nÃ£o Ã© null
        .map(item => ({
          description: item.description!,
          frequency: item._count.description,
          categoryId: item.categoryId,
          categoryName: item.categoryId ? categoriesById.get(item.categoryId) || null : null
        }));

      logger.debug('Autocomplete suggestions generated with type filter', {
        companyId,
        query: normalizedQuery,
        transactionType, // âœ… LOG DO TIPO
        resultCount: formattedSuggestions.length,
        topResult: formattedSuggestions[0]?.description
      });

      return formattedSuggestions;

    } catch (error) {
      logger.error('Error fetching description suggestions', {
        companyId,
        query: normalizedQuery,
        transactionType, // âœ… LOG DO TIPO NO ERRO
        error: error instanceof Error ? error.message : String(error)
      });
      
      // Em caso de erro, retornar array vazio em vez de lanÃ§ar exceÃ§Ã£o
      return [];
    }
  }
}



