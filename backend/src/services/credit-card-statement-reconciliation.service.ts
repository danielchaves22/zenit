import prisma from '../lib/prisma';
import {
  AccountType,
  CreditCardCreditKind,
  CreditCardInvoiceStatus,
  Prisma,
  TransactionStatus,
  TransactionType
} from '@prisma/client';
import CreditCardInvoiceService from './credit-card-invoice.service';
import FinancialTransactionService from './financial-transaction.service';
import FixedTransactionService, { buildOccurrenceKeyValue } from './fixed-transaction.service';
import CreditCardReconciliationCategorySuggestionService, {
  type CreditCardReconciliationCategorySuggestion
} from './credit-card-reconciliation-category-suggestion.service';
import {
  loadCreditCardDescriptionHistory,
  normalizeCreditCardHistoryDescription,
  type CreditCardDescriptionHistoryOption
} from './credit-card-reconciliation-history.service';
import {
  type ConfirmedExpenseHistory,
  loadConfirmedExpenseHistory,
  loadExpenseCategoriesByDescription,
  loadReconciliationDescriptionSuggestions,
  sameHistoryDescription
} from './reconciliation-description-suggestion.service';
import { logger } from '../utils/logger';
import { parseDecimal } from '../utils/money';
import { parseCreditCardOfx } from './credit-card-ofx-parser';
import type { CardSnapshot } from './credit-card-open-finance-snapshot';
import {
  addMonthsClamped,
  buildCreditCardInvoiceReferenceForMonth,
  resolveCreditCardInvoiceReference,
  resolveCreditCardInvoiceStatus
} from '../utils/credit-card';

const pdfParse: (dataBuffer: Buffer) => Promise<{ text: string }> = require('pdf-parse');
const CAIXA_BANK_CODE = 'CAIXA_ECONOMICA_FEDERAL';
const BRADESCO_BANK_CODE = 'BRADESCO';
const NUBANK_BANK_CODE = 'NUBANK';

export type CreditCardReconciliationSourceType = 'CAIXA_PDF' | 'BRADESCO_CSV' | 'NUBANK_CSV' | 'NUBANK_OFX' | 'OPEN_FINANCE';
export type CreditCardReconciliationItemStatus =
  | 'OK'
  | 'SIMILAR'
  | 'PENDING'
  | 'NOT_IMPORTABLE';
export type CreditCardReconciliationItemKind =
  | 'PURCHASE'
  | 'INSTALLMENT'
  | 'ANNUITY'
  | 'INTEREST'
  | 'FEE'
  | 'TAX'
  | 'PAYMENT'
  | 'BALANCE'
  | 'CREDIT'
  | 'ADJUSTMENT'
  | 'OTHER';

type StatementDirection = 'DEBIT' | 'CREDIT';
type StatementDatePrecision = 'PURCHASE_DATE' | 'STATEMENT_REFERENCE';

type ParsedStatementItem = {
  openFinance?: CardSnapshot['items'][number]['openFinance'];
  id: string;
  sequence: number;
  kind: CreditCardReconciliationItemKind;
  direction: StatementDirection;
  amount: string;
  signedAmount: string;
  purchaseDate: Date | null;
  createDate: Date;
  datePrecision: StatementDatePrecision;
  installmentNumber: number | null;
  totalInstallments: number | null;
  sourceDescription: string;
  sourceSection: string;
  cardSuffix: string | null;
  canImport: boolean;
  canImportAsCredit: boolean;
  nonImportableReason: string | null;
  rawLine: string;
};

type ParsedStatement = {
  openFinance?: { billKey: string; provisional?: false } | { provisional: true; unavailableCount: number };
  sourceType: CreditCardReconciliationSourceType;
  fileName: string | null;
  dueDate: Date;
  totalAmount: string;
  parsedNetAmount: string;
  referenceYear: number;
  referenceMonth: number;
  items: ParsedStatementItem[];
};

type StatementTargetReference = {
  referenceYear: number;
  referenceMonth: number;
};

type ExistingTransactionCandidate = {
  matchKey: string;
  matchSource: 'TRANSACTION' | 'PROJECTED_FIXED';
  id: number | null;
  fixedTemplateId: number | null;
  occurrenceKey: string | null;
  requiresFixedAlias?: boolean;
  description: string;
  amount: Prisma.Decimal;
  direction?: StatementDirection;
  date: Date;
  installmentNumber: number | null;
  totalInstallments: number | null;
  status: TransactionStatus;
  purchaseGroupId: string | null;
  importSourceType?: CreditCardReconciliationSourceType | null;
  openFinanceCardMovementKey?: string | null;
  importSourceDescription?: string | null;
  creditCardInvoice: {
    id: number;
    referenceYear: number;
    referenceMonth: number;
    status: CreditCardInvoiceStatus;
    dueDate?: Date | null;
  } | null;
};

type MatchReason =
  | 'EXACT'
  | 'MAPPED_FIXED'
  | 'AMBIGUOUS_EXACT'
  | 'INVOICE_DIVERGENCE'
  | 'AMOUNT_DIVERGENCE'
  | 'DATE_DIVERGENCE'
  | 'INSTALLMENT_DIVERGENCE'
  | 'NON_IMPORTABLE'
  | 'NO_MATCH';

type MatchClassification = {
  status: CreditCardReconciliationItemStatus;
  reason: MatchReason;
  matchedTransactions: ExistingTransactionCandidate[];
};

type FixedDescriptionAliasMap = Map<string, number>;

const SIMILAR_AMOUNT_TOLERANCE_CENTS = 10;

export type ReconciliationPreviewItem = {
  openFinance?: ParsedStatementItem['openFinance'];
  id: string;
  sequence: number;
  status: CreditCardReconciliationItemStatus;
  reason: MatchReason;
  kind: CreditCardReconciliationItemKind;
  direction: StatementDirection;
  amount: string;
  signedAmount: string;
  purchaseDate: string | null;
  datePrecision: StatementDatePrecision;
  installmentNumber: number | null;
  totalInstallments: number | null;
  sourceDescription: string;
  sourceSection: string;
  cardSuffix: string | null;
  canImport: boolean;
  canImportAsCredit: boolean;
  nonImportableReason: string | null;
  operationalMatchState?:
    | 'SUPPRESSED'
    | 'CLAIMED'
    | 'OUT_OF_SCOPE'
    | 'IDENTITY_CHANGED'
    | 'REVERSE_AMBIGUOUS'
    | 'UNCONFIRMED';
  categorySuggestion: CreditCardReconciliationCategorySuggestion;
  historyOptions?: CreditCardDescriptionHistoryOption[];
  historySuggestedMatchKey?: string | null;
  matchHistoryReason?: string;
  suggestedDescription?: string | null;
  descriptionHistoryReason?: string;
  matchedTransactions: Array<{
    matchKey: string;
    matchSource: 'TRANSACTION' | 'PROJECTED_FIXED';
    id: number | null;
    fixedTemplateId: number | null;
    occurrenceKey: string | null;
    description: string;
    amount: string;
    date: string;
    status: TransactionStatus;
    installmentNumber: number | null;
    totalInstallments: number | null;
    purchaseGroupId: string | null;
    invoiceReference: string | null;
    invoiceStatus: CreditCardInvoiceStatus | null;
  }>;
};

export type ReconciliationValueComparisonStatus =
  | 'MATCHED'
  | 'EXPLAINED'
  | 'UNEXPLAINED';

export type ReconciliationValueComparisonItem = {
  itemId: string;
  description: string;
  amount: string;
};

export type ReconciliationValueComparisonMatch = {
  itemId: string;
  sourceDescription: string;
  fileAmount: string;
  zenitAmount: string;
  differenceAmount: string;
  matchKey: string;
  transactionId: number | null;
  transactionDescription: string;
};

export type ReconciliationValueComparisonExtraItem = {
  matchKey: string;
  transactionId: number | null;
  description: string;
  amount: string;
};

export type ReconciliationValueComparison = {
  status: ReconciliationValueComparisonStatus;
  file: {
    reportedTotalAmount: string | null;
    comparableAmount: string;
    debitAmount: string;
    creditAmount: string;
    paymentAmount: string;
    balanceAmount: string;
    netAmount: string;
    comparableItemCount: number;
    creditCount: number;
    paymentCount: number;
  };
  zenit: {
    totalAmount: string;
    itemCount: number;
  };
  differenceAmount: string;
  absoluteDifferenceAmount: string;
  explainedDifferenceAmount: string;
  unexplainedDifferenceAmount: string;
  pairedCount: number;
  exactAmountCount: number;
  amountDivergenceCount: number;
  missingCount: number;
  extraCount: number;
  ambiguousCount: number;
  amountDivergences: ReconciliationValueComparisonMatch[];
  missingItems: ReconciliationValueComparisonItem[];
  extraItems: ReconciliationValueComparisonExtraItem[];
  ambiguousItems: ReconciliationValueComparisonItem[];
};

export type ReconciliationPreviewResult = {
  statement: {
    openFinance?: ParsedStatement['openFinance'];
    sourceType: CreditCardReconciliationSourceType;
    fileName: string | null;
    dueDate: string;
    totalAmount: string;
    parsedNetAmount: string;
    referenceYear: number;
    referenceMonth: number;
  };
  summary: {
    totalItems: number;
    okCount: number;
    similarCount: number;
    pendingCount: number;
    notImportableCount: number;
    importableCount: number;
    importableAmount: string;
    okAmount: string;
    similarAmount: string;
    pendingAmount: string;
    notImportableAmount: string;
  };
  valueComparison: ReconciliationValueComparison;
  items: ReconciliationPreviewItem[];
};

export type ReconciliationCommitResult = {
  statement: ReconciliationPreviewResult['statement'];
  summary: {
    selectedCount: number;
    createdCount: number;
    linkedFixedCount: number;
    skippedDuplicateCount: number;
    skippedNotImportableCount: number;
    failedCount: number;
  };
  results: Array<{
    itemId: string;
    status:
      | 'CREATED'
      | 'LINKED_FIXED'
      | 'SKIPPED_DUPLICATE'
      | 'SKIPPED_NOT_IMPORTABLE'
      | 'FAILED';
    message: string;
    createdTransactionIds: number[];
    linkedFixed?: {
      fixedTemplateId: number;
      occurrenceKey: string;
      matchKey: string;
      transactionId?: number;
      amountChanged?: boolean;
      keptCashAmount?: string;
    };
  }>;
};

export class CreditCardReconciliationItemCommitError extends Error {
  readonly itemId: string;

  constructor(itemId: string, message: string) {
    super(message);
    this.name = 'CreditCardReconciliationItemCommitError';
    this.itemId = itemId;
  }
}

function normalizePdfText(value: string): string {
  return value.split('\u0000').join('').replace(/\u00a0/g, ' ');
}

function normalizeInlineWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeComparableText(value: string | null | undefined) {
  return normalizeInlineWhitespace(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

function normalizeFixedDescriptionAlias(value: string | null | undefined) {
  return normalizeComparableText(value);
}

function isSameCalendarDate(left: Date, right: Date) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function differenceInDays(left: Date, right: Date) {
  const leftValue = new Date(left.getFullYear(), left.getMonth(), left.getDate()).getTime();
  const rightValue = new Date(right.getFullYear(), right.getMonth(), right.getDate()).getTime();
  return Math.round((leftValue - rightValue) / (1000 * 60 * 60 * 24));
}

function toAmountCents(value: Prisma.Decimal | string | number) {
  const numericValue = Number(
    value instanceof Prisma.Decimal
      ? value.toString()
      : value
  );

  return Number.isFinite(numericValue) ? Math.round(numericValue * 100) : 0;
}

function formatReference(referenceYear: number, referenceMonth: number) {
  return `${String(referenceMonth).padStart(2, '0')}/${referenceYear}`;
}

function formatIsoDate(value: Date | null) {
  return value ? value.toISOString() : null;
}

function buildDateWindow(items: ParsedStatementItem[]) {
  const explicitDates = items.flatMap((item) => {
    const anchorDate = item.purchaseDate || item.createDate;
    const dates = [anchorDate];

    if (
      item.kind === 'INSTALLMENT' &&
      item.purchaseDate &&
      item.installmentNumber &&
      item.installmentNumber > 1
    ) {
      dates.push(addMonthsClamped(item.purchaseDate, -(item.installmentNumber - 1)));
    }

    return dates;
  });

  const minDate = explicitDates.length > 0
    ? new Date(Math.min(...explicitDates.map((value) => value.getTime())))
    : new Date();
  const maxDate = explicitDates.length > 0
    ? new Date(Math.max(...explicitDates.map((value) => value.getTime())))
    : new Date();

  minDate.setDate(minDate.getDate() - 31);
  maxDate.setDate(maxDate.getDate() + 31);

  return { minDate, maxDate };
}

function getReferenceMonthOffset(
  fromReference: StatementTargetReference,
  toReference: StatementTargetReference
) {
  return (
    (toReference.referenceYear - fromReference.referenceYear) * 12 +
    (toReference.referenceMonth - fromReference.referenceMonth)
  );
}

function applyTargetReferenceToStatement(
  statement: ParsedStatement,
  targetReference: StatementTargetReference
): ParsedStatement {
  const currentReference = {
    referenceYear: statement.referenceYear,
    referenceMonth: statement.referenceMonth
  };
  const monthOffset = getReferenceMonthOffset(currentReference, targetReference);

  if (monthOffset === 0) {
    return statement;
  }

  return {
    ...statement,
    referenceYear: targetReference.referenceYear,
    referenceMonth: targetReference.referenceMonth,
    items: statement.items.map((item) =>
      item.datePrecision === 'STATEMENT_REFERENCE'
        ? {
            ...item,
            createDate: addMonthsClamped(item.createDate, monthOffset)
          }
        : item
    )
  };
}

function isCandidateInStatementReference(
  candidate: ExistingTransactionCandidate,
  referenceYear: number,
  referenceMonth: number
) {
  return (
    candidate.creditCardInvoice?.referenceYear === referenceYear &&
    candidate.creditCardInvoice?.referenceMonth === referenceMonth
  );
}

function hasCandidateInvoiceDivergence(
  candidate: ExistingTransactionCandidate,
  referenceYear: number,
  referenceMonth: number
) {
  return Boolean(candidate.creditCardInvoice) &&
    !isCandidateInStatementReference(candidate, referenceYear, referenceMonth);
}

function hasComparableAmountMatch(
  item: ParsedStatementItem,
  candidate: ExistingTransactionCandidate,
  amount: Prisma.Decimal
) {
  if (candidate.amount.equals(amount)) {
    return true;
  }

  const allowsTolerance =
    item.kind === 'INSTALLMENT' || candidate.matchSource === 'PROJECTED_FIXED';

  if (!allowsTolerance) {
    return false;
  }

  return Math.abs(toAmountCents(candidate.amount) - toAmountCents(amount))
    <= SIMILAR_AMOUNT_TOLERANCE_CENTS;
}

function normalizeInstallmentSignature(installmentNumber: number | null, totalInstallments: number | null) {
  return {
    installmentNumber: installmentNumber ?? 1,
    totalInstallments: totalInstallments ?? 1
  };
}

function filterCandidatesBySourceDescription(
  candidates: ExistingTransactionCandidate[],
  sourceDescription: string
) {
  const normalizedSourceDescription = normalizeComparableText(sourceDescription);
  if (!normalizedSourceDescription) {
    return [];
  }

  return candidates.filter((candidate) => {
    const normalizedCandidateDescription = normalizeComparableText(
      candidate.importSourceDescription
    );

    return Boolean(normalizedCandidateDescription) &&
      normalizedCandidateDescription === normalizedSourceDescription;
  });
}

function isFixedAliasEligibleItem(item: ParsedStatementItem) {
  return (
    item.kind === 'PURCHASE' &&
    !item.installmentNumber &&
    !item.totalInstallments
  );
}

function descriptionAliasSourceType(sourceType: CreditCardReconciliationSourceType) {
  return sourceType === 'NUBANK_OFX' ? 'NUBANK_CSV' : sourceType;
}

function isCompatibleReconciliationSource(
  sourceType: CreditCardReconciliationSourceType,
  accountSourceType: CreditCardReconciliationSourceType
) {
  return sourceType === accountSourceType
    || (accountSourceType === 'NUBANK_CSV' && sourceType === 'NUBANK_OFX');
}

async function loadFixedDescriptionAliases(params: {
  accountId: number;
  companyId: number;
  sourceType: CreditCardReconciliationSourceType;
  items: ParsedStatementItem[];
  existingTx?: Prisma.TransactionClient;
}): Promise<FixedDescriptionAliasMap> {
  const normalizedDescriptions = Array.from(
    new Set(
      params.items
        .filter((item) => isFixedAliasEligibleItem(item))
        .map((item) => normalizeFixedDescriptionAlias(item.sourceDescription))
        .filter(Boolean)
    )
  );

  if (normalizedDescriptions.length === 0) {
    return new Map();
  }

  const aliases = await (params.existingTx ?? prisma).creditCardRecurringDescriptionAlias.findMany({
    where: {
      companyId: params.companyId,
      accountId: params.accountId,
      sourceType: descriptionAliasSourceType(params.sourceType),
      normalizedSourceDescription: {
        in: normalizedDescriptions
      }
    },
    select: {
      fixedTemplateId: true,
      normalizedSourceDescription: true
    }
  });

  return new Map(
    aliases.map((alias) => [alias.normalizedSourceDescription, alias.fixedTemplateId])
  );
}

async function saveFixedDescriptionAlias(params: {
  accountId: number;
  companyId: number;
  userId: number;
  sourceType: CreditCardReconciliationSourceType;
  fixedTemplateId: number;
  sourceDescription: string;
  existingTx?: Prisma.TransactionClient;
}) {
  const normalizedSourceDescription = normalizeFixedDescriptionAlias(params.sourceDescription);

  if (!normalizedSourceDescription) {
    throw new Error('Descricao da fatura invalida para vinculo com fixa');
  }

  await (params.existingTx ?? prisma).creditCardRecurringDescriptionAlias.upsert({
    where: {
      unique_credit_card_recurring_description_alias: {
        accountId: params.accountId,
        sourceType: descriptionAliasSourceType(params.sourceType),
        normalizedSourceDescription
      }
    },
    create: {
      companyId: params.companyId,
      accountId: params.accountId,
      fixedTemplateId: params.fixedTemplateId,
      sourceType: descriptionAliasSourceType(params.sourceType),
      sourceDescription: params.sourceDescription,
      normalizedSourceDescription,
      createdBy: params.userId
    },
    update: {
      fixedTemplateId: params.fixedTemplateId,
      sourceDescription: params.sourceDescription
    }
  });

  return normalizedSourceDescription;
}

function buildImportNote(sourceType: CreditCardReconciliationSourceType, item: ParsedStatementItem) {
  const parts = [
    `Importado por conciliacao de cartao (${sourceType})`,
    `item ${item.id}`
  ];

  if (item.cardSuffix) {
    parts.push(`cartao final ${item.cardSuffix}`);
  }

  parts.push(`descricao original: ${item.sourceDescription}`);

  return parts.join(' - ');
}

function parseDdMmYyyy(value: string) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    throw new Error('Data da fatura invalida');
  }

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);

  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function parseYyyyMmDd(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new Error('Data do CSV invalida');
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function parseStatementDateFromFileName(fileName: string | null) {
  if (!fileName) {
    return null;
  }

  const isoMatch = fileName.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return new Date(
      Number(isoMatch[1]),
      Number(isoMatch[2]) - 1,
      Number(isoMatch[3]),
      12,
      0,
      0,
      0
    );
  }

  const compactMatch = fileName.match(/(?:^|[^\d])(\d{2})(\d{2})(\d{4})(?:[^\d]|$)/);
  if (!compactMatch) {
    return null;
  }

  return new Date(
    Number(compactMatch[3]),
    Number(compactMatch[2]) - 1,
    Number(compactMatch[1]),
    12,
    0,
    0,
    0
  );
}

function splitCsvLine(line: string) {
  const fields: string[] = [];
  let current = '';
  let insideQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (character === '"') {
      if (insideQuotes && line[index + 1] === '"') {
        current += '"';
        index += 1;
        continue;
      }

      insideQuotes = !insideQuotes;
      continue;
    }

    if (character === ',' && !insideQuotes) {
      fields.push(current);
      current = '';
      continue;
    }

    current += character;
  }

  fields.push(current);
  return fields.map((field) => field.trim());
}

function inferPurchaseDate(dayMonth: string, statementDueDate: Date) {
  const match = dayMonth.match(/^(\d{2})\/(\d{2})$/);
  if (!match) {
    return null;
  }

  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = statementDueDate.getFullYear();
  let candidate = new Date(year, month - 1, day, 12, 0, 0, 0);

  if (candidate.getTime() > statementDueDate.getTime()) {
    year -= 1;
    candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  }

  return candidate;
}

function inferOpenStatementPurchaseDate(dayMonth: string, statementDate: Date) {
  const match = dayMonth.match(/^(\d{2})\/(\d{2})$/);
  if (!match) {
    return null;
  }

  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = statementDate.getFullYear();
  let candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  const diffInDays = differenceInDays(candidate, statementDate);

  if (diffInDays > 180) {
    year -= 1;
    candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  } else if (diffInDays < -180) {
    year += 1;
    candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  }

  return candidate;
}

function buildReferenceMonthDate(referenceYear: number, referenceMonth: number, monthOffset = 0) {
  return new Date(referenceYear, referenceMonth - 1 + monthOffset, 1, 12, 0, 0, 0);
}

function decodeBase64File(base64Value: string) {
  const normalized = base64Value.includes(',')
    ? base64Value.slice(base64Value.indexOf(',') + 1)
    : base64Value;

  return Buffer.from(normalized, 'base64');
}

function isHeaderLine(value: string) {
  return (
    value === 'Demonstrativo' ||
    value.startsWith('Data Descrição') ||
    value.startsWith('DataDescrição') ||
    value.startsWith('Crédito/Débito') ||
    value.startsWith('CotaçãoValor Original') ||
    value.startsWith('Central de Atendimento') ||
    value.startsWith('Informações Complementares') ||
    value.startsWith('Informacoes Complementares') ||
    value === 'null'
  );
}

function isSectionTotalLine(value: string) {
  return (
    value.startsWith('Total COMPRAS') ||
    value.startsWith('Total OUTROS') ||
    value.startsWith('Total final') ||
    value.startsWith('Valor total desta fatura')
  );
}

function isNormalizedHeaderLine(value: string) {
  const normalized = normalizeComparableText(value);

  return (
    normalized === 'DEMONSTRATIVO' ||
    normalized.startsWith('DATA DESCRICAO') ||
    normalized.startsWith('DATADESCRICAO') ||
    normalized.startsWith('CREDITO/DEBITO') ||
    normalized.startsWith('COTACAO VALOR ORIGINAL') ||
    normalized.startsWith('COTACAOVALOR ORIGINAL') ||
    normalized.startsWith('CENTRAL DE ATENDIMENTO') ||
    normalized.startsWith('INFORMACOES COMPLEMENTARES') ||
    normalized === 'NULL'
  );
}

function isNormalizedSectionTotalLine(value: string) {
  const normalized = normalizeComparableText(value);

  return (
    normalized.startsWith('TOTAL COMPRAS') ||
    normalized.startsWith('TOTAL OUTROS') ||
    normalized.startsWith('TOTAL FINAL') ||
    normalized.startsWith('VALOR TOTAL DESTA FATURA')
  );
}

function classifyItemKind(
  section: string,
  description: string,
  direction: StatementDirection,
  hasInstallmentSignature = false
): CreditCardReconciliationItemKind {
  const normalizedDescription = normalizeComparableText(description);

  if (direction === 'CREDIT') {
    if (
      normalizedDescription.includes('PAGAMENTO') ||
      normalizedDescription.includes('PAGTO') ||
      normalizedDescription.includes('DEB EM C/C')
    ) {
      return 'PAYMENT';
    }

    if (normalizedDescription.includes('AJUSTE') || normalizedDescription.includes('CRED')) {
      return 'ADJUSTMENT';
    }

    return 'CREDIT';
  }

  if (
    normalizedDescription.startsWith('TOTAL DA FATURA ANTERIOR') ||
    normalizedDescription.startsWith('SALDO ANTERIOR')
  ) {
    return 'BALANCE';
  }

  if (section === 'ANNUITY' || normalizedDescription.includes('ANUIDADE')) {
    return 'ANNUITY';
  }

  if (normalizedDescription.includes('IOF')) {
    return 'TAX';
  }

  if (
    normalizedDescription.includes('JUROS') ||
    normalizedDescription.includes('ENCARGO')
  ) {
    return 'INTEREST';
  }

  if (normalizedDescription.includes('MULTA') || normalizedDescription.includes('MORA')) {
    return 'FEE';
  }

  if (section === 'INSTALLMENTS' || hasInstallmentSignature) {
    return 'INSTALLMENT';
  }

  if (section === 'PURCHASES' || section === 'STATEMENT') {
    return 'PURCHASE';
  }

  if (section === 'OTHER') {
    return 'OTHER';
  }

  return 'OTHER';
}

function resolveImportability(
  kind: CreditCardReconciliationItemKind,
  direction: StatementDirection
) {
  if (direction === 'CREDIT') {
    const canImportAsCredit = kind === 'CREDIT' || kind === 'ADJUSTMENT';
    return {
      canImport: false,
      canImportAsCredit,
      nonImportableReason: canImportAsCredit
        ? 'Credito ainda nao lancado'
        : 'Pagamento de fatura e apenas informativo'
    };
  }

  if (kind === 'BALANCE') {
    return {
      canImport: false,
      canImportAsCredit: false,
      nonImportableReason: 'Saldo de fatura anterior e apenas informativo'
    };
  }

  if (kind === 'PAYMENT') {
    return {
      canImport: false,
      canImportAsCredit: false,
      nonImportableReason: 'Pagamento de fatura nao e importado por esta rotina'
    };
  }

  return {
    canImport: true,
    canImportAsCredit: false,
    nonImportableReason: null
  };
}

function resolveImportabilityWithAmount(
  kind: CreditCardReconciliationItemKind,
  direction: StatementDirection,
  amount: string
) {
  if (parseDecimal(amount).lte(0)) {
    return {
      canImport: false,
      canImportAsCredit: false,
      nonImportableReason: 'Lancamento com valor zero nao pode ser importado'
    };
  }

  return resolveImportability(kind, direction);
}

function parseCaixaStatementLine(params: {
  line: string;
  sequence: number;
  statementDueDate: Date;
  statementReferenceYear: number;
  statementReferenceMonth: number;
  section: string;
  cardSuffix: string | null;
}): ParsedStatementItem | null {
  const {
    line,
    sequence,
    statementDueDate,
    statementReferenceYear,
    statementReferenceMonth,
    section,
    cardSuffix
  } = params;

  const datedMatch = line.match(/^(\d{2}\/\d{2})(.+?)(\d{1,3}(?:\.\d{3})*,\d{2})([DC])$/);

  if (datedMatch) {
    const dayMonth = datedMatch[1];
    const payload = normalizeInlineWhitespace(datedMatch[2]);
    const amount = parseDecimal(datedMatch[3]).toString();
    const direction: StatementDirection = datedMatch[4] === 'C' ? 'CREDIT' : 'DEBIT';
    const installmentMatch = payload.match(/^(.*?)(\d{2})\s+DE\s+(\d{2})(.*)$/);
    const sourceDescription = installmentMatch
      ? normalizeInlineWhitespace(`${installmentMatch[1]} ${installmentMatch[4]}`.trim())
      : payload;
    const installmentNumber = installmentMatch ? Number(installmentMatch[2]) : null;
    const totalInstallments = installmentMatch ? Number(installmentMatch[3]) : null;
    const kind = classifyItemKind(
      section,
      sourceDescription,
      direction,
      Boolean(installmentMatch)
    );
    const { canImport, canImportAsCredit, nonImportableReason } = resolveImportabilityWithAmount(
      kind,
      direction,
      amount
    );
    const purchaseDate = inferPurchaseDate(dayMonth, statementDueDate);
    const signedAmount = direction === 'CREDIT' ? `-${amount}` : amount;

    return {
      id: `item-${String(sequence).padStart(4, '0')}`,
      sequence,
      kind,
      direction,
      amount,
      signedAmount,
      purchaseDate,
      createDate: purchaseDate || statementDueDate,
      datePrecision: 'PURCHASE_DATE',
      installmentNumber,
      totalInstallments,
      sourceDescription,
      sourceSection: section,
      cardSuffix,
      canImport,
      canImportAsCredit,
      nonImportableReason,
      rawLine: line
    };
  }

  if (section === 'ANNUITY') {
    const annuityInstallmentMatch = line.match(
      /^(.+?)(\d{2})\/\s*(\d{2})(\d{1,3}(?:\.\d{3})*,\d{2})([DC])$/
    );

    if (annuityInstallmentMatch) {
      const sourceDescription = normalizeInlineWhitespace(annuityInstallmentMatch[1]);
      const installmentNumber = Number(annuityInstallmentMatch[2]);
      const totalInstallments = Number(annuityInstallmentMatch[3]);
      const amount = parseDecimal(annuityInstallmentMatch[4]).toString();
      const direction: StatementDirection =
        annuityInstallmentMatch[5] === 'C' ? 'CREDIT' : 'DEBIT';
      const kind = classifyItemKind(
        section,
        sourceDescription,
        direction,
        true
      );
      const { canImport, canImportAsCredit, nonImportableReason } = resolveImportabilityWithAmount(
        kind,
        direction,
        amount
      );
      const signedAmount = direction === 'CREDIT' ? `-${amount}` : amount;
      const createDate =
        installmentNumber > 1
          ? buildReferenceMonthDate(
              statementReferenceYear,
              statementReferenceMonth,
              -(installmentNumber - 1)
            )
          : buildReferenceMonthDate(statementReferenceYear, statementReferenceMonth);

      return {
        id: `item-${String(sequence).padStart(4, '0')}`,
        sequence,
        kind,
        direction,
        amount,
        signedAmount,
        purchaseDate: null,
        createDate,
        datePrecision: 'STATEMENT_REFERENCE',
        installmentNumber,
        totalInstallments,
        sourceDescription,
        sourceSection: section,
        cardSuffix,
        canImport,
        canImportAsCredit,
        nonImportableReason,
        rawLine: line
      };
    }

    const annuityMatch = line.match(/^(.+?)(\d{1,3}(?:\.\d{3})*,\d{2})([DC])$/);
    if (!annuityMatch) {
      return null;
    }

    const payload = normalizeInlineWhitespace(annuityMatch[1]);
    const direction: StatementDirection = annuityMatch[3] === 'C' ? 'CREDIT' : 'DEBIT';
    const parcelMatch = payload.match(/^(.*?)(\d{2})\/\s*(\d{2})$/);
    const sourceDescription = parcelMatch
      ? normalizeInlineWhitespace(parcelMatch[1])
      : payload;
    const installmentNumber = parcelMatch ? Number(parcelMatch[2]) : null;
    const totalInstallments = parcelMatch ? Number(parcelMatch[3]) : null;
    const amount = parseDecimal(annuityMatch[2]).toString();
    const kind = classifyItemKind(
      section,
      sourceDescription,
      direction,
      Boolean(parcelMatch)
    );
    const { canImport, canImportAsCredit, nonImportableReason } = resolveImportabilityWithAmount(
      kind,
      direction,
      amount
    );
    const signedAmount = direction === 'CREDIT' ? `-${amount}` : amount;
    const createDate =
      installmentNumber && installmentNumber > 1
        ? buildReferenceMonthDate(
            statementReferenceYear,
            statementReferenceMonth,
            -(installmentNumber - 1)
          )
        : buildReferenceMonthDate(statementReferenceYear, statementReferenceMonth);

    return {
      id: `item-${String(sequence).padStart(4, '0')}`,
      sequence,
      kind,
      direction,
      amount,
      signedAmount,
      purchaseDate: null,
      createDate,
      datePrecision: 'STATEMENT_REFERENCE',
      installmentNumber,
      totalInstallments,
      sourceDescription,
      sourceSection: section,
      cardSuffix,
      canImport,
      canImportAsCredit,
      nonImportableReason,
      rawLine: line
    };
  }

  return null;
}

function parseCaixaStatementText(text: string, fileName: string | null): ParsedStatement {
  const normalizedText = normalizePdfText(text);
  const dueDateMatch = normalizedText.match(/VENCIMENTO\s+(\d{2}\/\d{2}\/\d{4})/i);
  const totalAmountMatch =
    normalizedText.match(/VALOR TOTAL DESTA FATURA\s+R\$\s*([\d.,]+)/i) ||
    normalizedText.match(/Valor total desta fatura R\$\s*([\d.,]+)/i);

  if (!dueDateMatch || !totalAmountMatch) {
    throw new Error('Nao foi possivel identificar vencimento e total da fatura da Caixa');
  }

  const dueDate = parseDdMmYyyy(dueDateMatch[1]);
  const totalAmount = parseDecimal(totalAmountMatch[1]).toString();
  const referenceYear = dueDate.getFullYear();
  const referenceMonth = dueDate.getMonth() + 1;
  const lines = normalizedText
    .split(/\r\n|\n|\r/)
    .filter((line) => line.trim().length > 0);
  const firstDemonstrativoIndex = lines.findIndex(
    (line) => normalizeComparableText(line) === 'DEMONSTRATIVO'
  );

  if (firstDemonstrativoIndex === -1) {
    throw new Error('Nao foi possivel localizar o demonstrativo da fatura da Caixa');
  }

  const items: ParsedStatementItem[] = [];
  let currentSection = 'STATEMENT';
  let currentCardSuffix: string | null = null;
  let sequence = 0;

  for (const line of lines.slice(firstDemonstrativoIndex + 1)) {
    const normalizedLine = normalizeComparableText(line);

    if (isNormalizedHeaderLine(line)) {
      continue;
    }

    if (
      normalizedLine.startsWith('LEGENDA') ||
      normalizedLine.startsWith('OPERACAO CONTRATADA')
    ) {
      break;
    }

    const normalizedCardHolderMatch = normalizedLine.match(/^(.+?) \(CARTAO (\d{4})\)$/);
    if (
      normalizedCardHolderMatch &&
      !normalizedLine.startsWith('COMPRAS ') &&
      !normalizedLine.startsWith('COMPRAS PARCELADAS ') &&
      !normalizedLine.startsWith('OUTROS ')
    ) {
      currentCardSuffix = normalizedCardHolderMatch[2];
      continue;
    }

    const normalizedPurchaseSectionMatch = normalizedLine.match(/^COMPRAS \(CARTAO (\d{4})\)$/);
    if (normalizedPurchaseSectionMatch) {
      currentSection = 'PURCHASES';
      currentCardSuffix = normalizedPurchaseSectionMatch[1];
      continue;
    }

    const normalizedInstallmentSectionMatch = normalizedLine.match(
      /^COMPRAS PARCELADAS \(CARTAO (\d{4})\)$/
    );
    if (normalizedInstallmentSectionMatch) {
      currentSection = 'INSTALLMENTS';
      currentCardSuffix = normalizedInstallmentSectionMatch[1];
      continue;
    }

    const normalizedOtherSectionMatch = normalizedLine.match(/^OUTROS \(CARTAO (\d{4})\)$/);
    if (normalizedOtherSectionMatch) {
      currentSection = 'OTHER';
      currentCardSuffix = normalizedOtherSectionMatch[1];
      continue;
    }

    if (normalizedLine === 'ANUIDADE') {
      currentSection = 'ANNUITY';
      continue;
    }

    if (isNormalizedSectionTotalLine(line)) {
      continue;
    }

    if (line.startsWith('Legenda') || line.startsWith('Operação Contratada') || line.startsWith('Operacao Contratada')) {
      break;
    }

    const cardHolderMatch = line.match(/^(.+?) \(Cartão (\d{4})\)$/);
    if (cardHolderMatch) {
      currentCardSuffix = cardHolderMatch[2];
      continue;
    }

    const purchaseSectionMatch = line.match(/^COMPRAS \(Cartão (\d{4})\)$/);
    if (purchaseSectionMatch) {
      currentSection = 'PURCHASES';
      currentCardSuffix = purchaseSectionMatch[1];
      continue;
    }

    const installmentSectionMatch = line.match(/^COMPRAS PARCELADAS \(Cartão (\d{4})\)$/);
    if (installmentSectionMatch) {
      currentSection = 'INSTALLMENTS';
      currentCardSuffix = installmentSectionMatch[1];
      continue;
    }

    const otherSectionMatch = line.match(/^OUTROS \(Cartão (\d{4})\)$/);
    if (otherSectionMatch) {
      currentSection = 'OTHER';
      currentCardSuffix = otherSectionMatch[1];
      continue;
    }

    if (line === 'ANUIDADE') {
      currentSection = 'ANNUITY';
      continue;
    }

    if (isSectionTotalLine(line)) {
      continue;
    }

    sequence += 1;
    const parsedLine = parseCaixaStatementLine({
      line,
      sequence,
      statementDueDate: dueDate,
      statementReferenceYear: referenceYear,
      statementReferenceMonth: referenceMonth,
      section: currentSection,
      cardSuffix: currentCardSuffix
    });

    if (!parsedLine) {
      continue;
    }

    items.push(parsedLine);
  }

  const parsedNetAmount = items.reduce(
    (sum, item) => sum.plus(parseDecimal(item.signedAmount)),
    new Prisma.Decimal(0)
  );

  return {
    sourceType: 'CAIXA_PDF',
    fileName,
    dueDate,
    totalAmount,
    parsedNetAmount: parsedNetAmount.toString(),
    referenceYear,
    referenceMonth,
    items
  };
}

function parseCaixaOpenStatementLine(params: {
  line: string;
  sequence: number;
  statementDate: Date;
  cardSuffix: string | null;
  section: string;
}): ParsedStatementItem | null {
  const fields = params.line.split('\t').map((field) => field.trim());
  if (fields.length < 4) {
    return null;
  }

  const dateValue = fields[0];
  const rawDescription = normalizeInlineWhitespace(fields.slice(1, -2).join(' '));
  const creditField = normalizeInlineWhitespace(fields[fields.length - 2] || '');
  const debitField = normalizeInlineWhitespace(fields[fields.length - 1] || '');

  if (!/^\d{2}\/\d{2}$/.test(dateValue) || !rawDescription || (!creditField && !debitField)) {
    return null;
  }

  const direction: StatementDirection = creditField ? 'CREDIT' : 'DEBIT';
  const amountField = debitField || creditField;
  const amount = parseDecimal(amountField.replace(/[CD]$/i, '')).toString();
  const installmentMatch = rawDescription.match(/^(.*?)(\d{2})\s+(\d{2})$/);
  const annuityInstallmentMatch = installmentMatch
    ? null
    : rawDescription.match(/^(\d{2})\s+PARCELA\s+(.+)$/i);
  const sourceDescription = installmentMatch
    ? normalizeInlineWhitespace(installmentMatch[1])
    : annuityInstallmentMatch
      ? normalizeInlineWhitespace(annuityInstallmentMatch[2])
      : rawDescription;
  const installmentNumber = installmentMatch
    ? Number(installmentMatch[2])
    : annuityInstallmentMatch
      ? Number(annuityInstallmentMatch[1])
      : null;
  const totalInstallments = installmentMatch ? Number(installmentMatch[3]) : null;
  const kind = classifyItemKind(
    params.section,
    sourceDescription,
    direction,
    Boolean(installmentMatch)
  );
  const { canImport, canImportAsCredit, nonImportableReason } = resolveImportabilityWithAmount(
    kind,
    direction,
    amount
  );
  const purchaseDate = inferOpenStatementPurchaseDate(dateValue, params.statementDate);
  const signedAmount = direction === 'CREDIT' ? `-${amount}` : amount;

  return {
    id: `item-${String(params.sequence).padStart(4, '0')}`,
    sequence: params.sequence,
    kind,
    direction,
    amount,
    signedAmount,
    purchaseDate,
    createDate: purchaseDate || params.statementDate,
    datePrecision: 'PURCHASE_DATE',
    installmentNumber,
    totalInstallments,
    sourceDescription,
    sourceSection: getStatementSourceSection(kind),
    cardSuffix: params.cardSuffix,
    canImport,
    canImportAsCredit,
    nonImportableReason,
    rawLine: params.line
  };
}

function parseCaixaOpenStatementText(text: string, fileName: string | null): ParsedStatement {
  const normalizedText = text.replace(/\uFEFF/g, '');
  const totalAmountMatch = normalizedText.match(/Total parcial \(R\$\):\s*([\d.,]+)([CD])?/i);
  const statementDateMatch = normalizedText.match(/Cota[çc][aã]o\s+D[oó]lar\s+em\s+(\d{2}\/\d{2}\/\d{4})/i);

  if (!totalAmountMatch) {
    throw new Error('Nao foi possivel identificar o total parcial da fatura aberta da Caixa');
  }

  const statementDate = statementDateMatch
    ? parseDdMmYyyy(statementDateMatch[1])
    : parseStatementDateFromFileName(fileName);
  if (!statementDate) {
    throw new Error(
      'Nao foi possivel identificar a data de referencia da fatura aberta da Caixa'
    );
  }

  const totalAmount = parseDecimal(totalAmountMatch[1]).toString();
  const lines = normalizedText
    .split(/\r\n|\n|\r/)
    .filter((line) => line.trim().length > 0);

  const items: ParsedStatementItem[] = [];
  let currentCardSuffix: string | null = null;
  let currentSection = 'PURCHASES';
  let insideTransactions = false;
  let sequence = 0;

  for (const line of lines) {
    const trimmedLine = line.trim();
    const normalizedLine = normalizeComparableText(trimmedLine);

    if (
      normalizedLine.startsWith('TOTAL PARCIAL') ||
      normalizedLine.startsWith('COTACAO DOLAR') ||
      normalizedLine.startsWith('SALDO DISPONIVEL') ||
      normalizedLine.startsWith('* COTACAO DA DATA') ||
      normalizedLine === 'NULL'
    ) {
      continue;
    }

    const cardHolderMatch = trimmedLine.match(/^Seta\s+.+?-\s+.*?(\d{4})$/i);
    if (cardHolderMatch) {
      currentCardSuffix = cardHolderMatch[1];
      insideTransactions = false;
      currentSection = 'PURCHASES';
      continue;
    }

    if (normalizedLine.startsWith('MOVIMENTACOES NACIONAIS')) {
      currentSection = 'PURCHASES';
      insideTransactions = true;
      continue;
    }

    if (normalizedLine.startsWith('MOVIMENTACOES INTERNACIONAIS')) {
      currentSection = 'PURCHASES';
      insideTransactions = true;
      continue;
    }

    if (
      normalizedLine === 'DATA DESCRITIVO CREDITO DEBITO' ||
      normalizedLine.startsWith('* NAO FORAM ENCONTRADOS LANCAMENTOS')
    ) {
      continue;
    }

    if (!currentCardSuffix || !insideTransactions) {
      continue;
    }

    sequence += 1;
    const parsedLine = parseCaixaOpenStatementLine({
      line,
      sequence,
      statementDate,
      cardSuffix: currentCardSuffix,
      section: currentSection
    });

    if (!parsedLine) {
      sequence -= 1;
      continue;
    }

    items.push(parsedLine);
  }

  if (items.length === 0) {
    throw new Error(
      'Nenhum lancamento valido foi encontrado na fatura aberta em texto da Caixa'
    );
  }

  const parsedNetAmount = items.reduce(
    (sum, item) => sum.plus(parseDecimal(item.signedAmount)),
    new Prisma.Decimal(0)
  );

  return {
    sourceType: 'CAIXA_PDF',
    fileName,
    dueDate: statementDate,
    totalAmount,
    parsedNetAmount: parsedNetAmount.toString(),
    referenceYear: statementDate.getFullYear(),
    referenceMonth: statementDate.getMonth() + 1,
    items
  };
}

function isBradescoHeaderLine(value: string) {
  const normalized = value
    .toLowerCase()
    .replace(/\s+/g, '');

  return (
    normalized.startsWith('data;hist') &&
    normalized.includes('valor(us$);valor(r$)')
  );
}

function getStatementSourceSection(kind: CreditCardReconciliationItemKind) {
  if (kind === 'PURCHASE') {
    return 'PURCHASES';
  }

  if (kind === 'INSTALLMENT') {
    return 'INSTALLMENTS';
  }

  if (kind === 'ANNUITY') {
    return 'ANNUITY';
  }

  return 'OTHER';
}

function parseBradescoStatementLine(params: {
  line: string;
  sequence: number;
  statementDate: Date;
  cardSuffix: string | null;
}): ParsedStatementItem | null {
  const fields = params.line.split(';').map((field) => field.trim());
  if (fields.length < 4) {
    return null;
  }

  const dateValue = fields[0];
  const rawDescription = normalizeInlineWhitespace(fields[1]);
  const amountField = normalizeInlineWhitespace(fields[3]);

  if (!dateValue || !rawDescription || !amountField) {
    return null;
  }

  const dateMatch = dateValue.match(/^(\d{2})\/(\d{2})$/);
  if (!dateMatch) {
    return null;
  }

  const purchaseDate = inferPurchaseDate(dateValue, params.statementDate);
  const signedAmountDecimal = parseDecimal(amountField);
  const direction: StatementDirection = signedAmountDecimal.lt(0) ? 'CREDIT' : 'DEBIT';
  const amount = parseDecimal(amountField.replace('-', '')).toString();
  const installmentMatch = rawDescription.match(/^(.*\S)\s+(\d{1,3})\/(\d{1,3})$/);
  const sourceDescription = installmentMatch
    ? normalizeInlineWhitespace(installmentMatch[1])
    : rawDescription;
  const installmentNumber = installmentMatch ? Number(installmentMatch[2]) : null;
  const totalInstallments = installmentMatch ? Number(installmentMatch[3]) : null;
  const kind = classifyItemKind(
    'STATEMENT',
    sourceDescription,
    direction,
    Boolean(installmentMatch)
  );
  const { canImport, canImportAsCredit, nonImportableReason } = resolveImportabilityWithAmount(
    kind,
    direction,
    amount
  );
  const signedAmount = direction === 'CREDIT' ? `-${amount}` : amount;

  return {
    id: `item-${String(params.sequence).padStart(4, '0')}`,
    sequence: params.sequence,
    kind,
    direction,
    amount,
    signedAmount,
    purchaseDate,
    createDate: purchaseDate || params.statementDate,
    datePrecision: 'PURCHASE_DATE',
    installmentNumber,
    totalInstallments,
    sourceDescription,
    sourceSection: getStatementSourceSection(kind),
    cardSuffix: params.cardSuffix,
    canImport,
    canImportAsCredit,
    nonImportableReason,
    rawLine: params.line
  };
}

function parseBradescoStatementText(text: string, fileName: string | null): ParsedStatement {
  const normalizedText = text.replace(/\uFEFF/g, '');
  const statementDateMatch = normalizedText.match(/Data:\s*(\d{2}\/\d{2}\/\d{4})/i);
  const totalAmountMatch = normalizedText.match(/Total da fatura em Real:\s*;;;?\s*([-\d.,]+)/i);

  if (!statementDateMatch || !totalAmountMatch) {
    throw new Error('Nao foi possivel identificar data e total da fatura do Bradesco');
  }

  const statementDate = parseDdMmYyyy(statementDateMatch[1]);
  const totalAmount = parseDecimal(totalAmountMatch[1]).toString();
  const referenceYear = statementDate.getFullYear();
  const referenceMonth = statementDate.getMonth() + 1;
  const lines = normalizedText
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean);

  const items: ParsedStatementItem[] = [];
  let currentCardSuffix: string | null = null;
  let sequence = 0;
  let insideTransactions = false;

  for (const line of lines) {
    if (/^Data:\s*\d{2}\/\d{2}\/\d{4}/i.test(line)) {
      continue;
    }

    if (/^Situa[cç][aã]o da Fatura:/i.test(line)) {
      continue;
    }

    if (
      /^Total da fatura em Real:/i.test(line) ||
      /^Resumo das Despesas/i.test(line) ||
      /^Taxas;/i.test(line) ||
      /^Taxas$/i.test(line)
    ) {
      break;
    }

    const cardMatch = line.match(/^.+?;;;\s*(\d{4})$/);
    if (cardMatch) {
      currentCardSuffix = cardMatch[1];
      insideTransactions = false;
      continue;
    }

    if (isBradescoHeaderLine(line)) {
      insideTransactions = true;
      continue;
    }

    if (!currentCardSuffix || !insideTransactions) {
      continue;
    }

    sequence += 1;
    const parsedLine = parseBradescoStatementLine({
      line,
      sequence,
      statementDate,
      cardSuffix: currentCardSuffix
    });

    if (!parsedLine) {
      sequence -= 1;
      continue;
    }

    items.push(parsedLine);
  }

  const parsedNetAmount = items.reduce(
    (sum, item) => sum.plus(parseDecimal(item.signedAmount)),
    new Prisma.Decimal(0)
  );

  return {
    sourceType: 'BRADESCO_CSV',
    fileName,
    dueDate: statementDate,
    totalAmount,
    parsedNetAmount: parsedNetAmount.toString(),
    referenceYear,
    referenceMonth,
    items
  };
}

function parseNubankStatementLine(params: {
  line: string;
  sequence: number;
}): ParsedStatementItem | null {
  const fields = splitCsvLine(params.line);
  if (fields.length < 3) {
    return null;
  }

  const purchaseDateValue = fields[0];
  const rawDescription = normalizeInlineWhitespace(fields[1]);
  const amountField = normalizeInlineWhitespace(fields[2]);

  if (!purchaseDateValue || !rawDescription || !amountField) {
    return null;
  }

  const purchaseDate = parseYyyyMmDd(purchaseDateValue);
  const signedAmountDecimal = parseDecimal(amountField);
  const direction: StatementDirection = signedAmountDecimal.lt(0) ? 'CREDIT' : 'DEBIT';
  const amount = parseDecimal(amountField.replace('-', '')).toString();
  const installmentMatch = rawDescription.match(
    /^(.*?)(?:\s*-\s*)?parcela\s+(\d{1,3})\/(\d{1,3})$/i
  );
  const sourceDescription = installmentMatch
    ? normalizeInlineWhitespace(installmentMatch[1])
    : rawDescription;
  const installmentNumber = installmentMatch ? Number(installmentMatch[2]) : null;
  const totalInstallments = installmentMatch ? Number(installmentMatch[3]) : null;
  const kind = classifyItemKind(
    'STATEMENT',
    sourceDescription,
    direction,
    Boolean(installmentMatch)
  );
  const { canImport, canImportAsCredit, nonImportableReason } = resolveImportabilityWithAmount(
    kind,
    direction,
    amount
  );
  const signedAmount = direction === 'CREDIT' ? `-${amount}` : amount;

  return {
    id: `item-${String(params.sequence).padStart(4, '0')}`,
    sequence: params.sequence,
    kind,
    direction,
    amount,
    signedAmount,
    purchaseDate,
    createDate: purchaseDate,
    datePrecision: 'PURCHASE_DATE',
    installmentNumber,
    totalInstallments,
    sourceDescription,
    sourceSection: getStatementSourceSection(kind),
    cardSuffix: null,
    canImport,
    canImportAsCredit,
    nonImportableReason,
    rawLine: params.line
  };
}

function parseNubankStatementText(text: string, fileName: string | null): ParsedStatement {
  const normalizedText = text.replace(/\uFEFF/g, '');
  const lines = normalizedText
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error('CSV do Nubank vazio ou incompleto');
  }

  const header = splitCsvLine(lines[0]).map((field) => normalizeComparableText(field));
  if (header[0] !== 'DATE' || header[1] !== 'TITLE' || header[2] !== 'AMOUNT') {
    throw new Error('Cabecalho do CSV do Nubank nao reconhecido');
  }

  const items: ParsedStatementItem[] = [];
  let sequence = 0;

  for (const line of lines.slice(1)) {
    sequence += 1;
    const parsedLine = parseNubankStatementLine({
      line,
      sequence
    });

    if (!parsedLine) {
      sequence -= 1;
      continue;
    }

    items.push(parsedLine);
  }

  if (items.length === 0) {
    throw new Error('Nenhum lancamento valido foi encontrado no CSV do Nubank');
  }

  const parsedNetAmount = items.reduce(
    (sum, item) => sum.plus(parseDecimal(item.signedAmount)),
    new Prisma.Decimal(0)
  );
  const statementDate =
    parseStatementDateFromFileName(fileName) ||
    items.reduce(
      (latest, item) =>
        item.purchaseDate && item.purchaseDate.getTime() > latest.getTime()
          ? item.purchaseDate
          : latest,
      items[0].purchaseDate || items[0].createDate
    );

  return {
    sourceType: 'NUBANK_CSV',
    fileName,
    dueDate: statementDate,
    totalAmount: parsedNetAmount.toString(),
    parsedNetAmount: parsedNetAmount.toString(),
    referenceYear: statementDate.getFullYear(),
    referenceMonth: statementDate.getMonth() + 1,
    items
  };
}

function parseNubankOfxStatement(buffer: Buffer, fileName: string | null): ParsedStatement {
  const ofx = parseCreditCardOfx(buffer);
  const items: ParsedStatementItem[] = ofx.transactions.map((transaction, index) => {
    const purchaseDate = parseYyyyMmDd(transaction.date);
    const ofxAmount = new Prisma.Decimal(transaction.amount);
    // OFX expresses purchases as debits; the invoice model uses positive charges.
    const signedAmount = ofxAmount.negated();
    const amount = ofxAmount.abs().toString();
    const direction: StatementDirection = ofxAmount.gt(0) ? 'CREDIT' : 'DEBIT';
    const installmentMatch = transaction.description.match(
      /^(.*?)(?:\s*-\s*)?parcela\s+(\d{1,3})\/(\d{1,3})$/i
    );
    const sourceDescription = installmentMatch
      ? normalizeInlineWhitespace(installmentMatch[1])
      : transaction.description;
    const installmentNumber = installmentMatch ? Number(installmentMatch[2]) : null;
    const totalInstallments = installmentMatch ? Number(installmentMatch[3]) : null;
    if (installmentMatch && (
      !sourceDescription || !installmentNumber || !totalInstallments || installmentNumber > totalInstallments
    )) {
      throw new Error('Parcelamento invalido no OFX do cartao Nubank');
    }

    let kind = classifyItemKind('STATEMENT', sourceDescription, direction, Boolean(installmentMatch));
    if (direction === 'CREDIT' && transaction.type === 'PAYMENT') kind = 'PAYMENT';
    else if (direction === 'DEBIT' && transaction.type === 'INT') kind = 'INTEREST';
    else if (direction === 'DEBIT' && ['FEE', 'SRVCHG'].includes(transaction.type)) kind = 'FEE';

    return {
      id: transaction.id,
      sequence: index + 1,
      kind,
      direction,
      amount,
      signedAmount: signedAmount.toString(),
      purchaseDate,
      createDate: purchaseDate,
      datePrecision: 'PURCHASE_DATE',
      installmentNumber,
      totalInstallments,
      sourceDescription,
      sourceSection: getStatementSourceSection(kind),
      cardSuffix: null,
      ...resolveImportabilityWithAmount(kind, direction, amount),
      rawLine: transaction.raw
    };
  });
  const parsedNetAmount = items.reduce(
    (sum, item) => sum.plus(item.signedAmount), new Prisma.Decimal(0)
  ).toString();
  const statementDate = parseStatementDateFromFileName(fileName)
    || (ofx.endDate ? parseYyyyMmDd(ofx.endDate) : null)
    || items.reduce((latest, item) => item.createDate > latest ? item.createDate : latest, items[0].createDate);

  return {
    sourceType: 'NUBANK_OFX',
    fileName,
    dueDate: statementDate,
    totalAmount: parsedNetAmount,
    parsedNetAmount,
    referenceYear: statementDate.getFullYear(),
    referenceMonth: statementDate.getMonth() + 1,
    items
  };
}

function toPreviewMatchTransaction(candidate: ExistingTransactionCandidate) {
  return {
    matchKey: candidate.matchKey,
    matchSource: candidate.matchSource,
    id: candidate.id,
    fixedTemplateId: candidate.fixedTemplateId,
    occurrenceKey: candidate.occurrenceKey,
    description: candidate.description,
    amount: candidate.amount.toString(),
    date: candidate.date.toISOString(),
    status: candidate.status,
    installmentNumber: candidate.installmentNumber,
    totalInstallments: candidate.totalInstallments,
    purchaseGroupId: candidate.purchaseGroupId,
    invoiceReference: candidate.creditCardInvoice
      ? formatReference(
          candidate.creditCardInvoice.referenceYear,
          candidate.creditCardInvoice.referenceMonth
        )
      : null,
    invoiceStatus: candidate.creditCardInvoice?.status || null
  };
}

function classifyMatches(
  item: ParsedStatementItem,
  candidates: ExistingTransactionCandidate[],
  referenceYear: number,
  referenceMonth: number,
  fixedDescriptionAliases: FixedDescriptionAliasMap = new Map()
): MatchClassification {
  if (!item.canImport && !item.canImportAsCredit) {
    return {
      status: 'NOT_IMPORTABLE',
      reason: 'NON_IMPORTABLE',
      matchedTransactions: []
    };
  }

  const mappedTemplateId = isFixedAliasEligibleItem(item)
    ? fixedDescriptionAliases.get(normalizeFixedDescriptionAlias(item.sourceDescription))
    : undefined;
  candidates = candidates.filter(candidate => (candidate.direction ?? 'DEBIT') === item.direction &&
    (!item.openFinance || !candidate.openFinanceCardMovementKey || candidate.openFinanceCardMovementKey === item.id) &&
    (!candidate.requiresFixedAlias || candidate.fixedTemplateId === mappedTemplateId));

  const amount = parseDecimal(item.amount);
  const importInstallments = normalizeInstallmentSignature(
    item.installmentNumber,
    item.totalInstallments
  );

  const exactMatches = candidates.filter((candidate) => {
    if (!parseDecimal(candidate.amount).equals(amount)) {
      return false;
    }

    const candidateInstallments = normalizeInstallmentSignature(
      candidate.installmentNumber,
      candidate.totalInstallments
    );

    if (
      candidateInstallments.installmentNumber !== importInstallments.installmentNumber ||
      candidateInstallments.totalInstallments !== importInstallments.totalInstallments
    ) {
      return false;
    }

    if (item.datePrecision === 'PURCHASE_DATE' && item.purchaseDate) {
      return (
        isSameCalendarDate(candidate.date, item.purchaseDate) &&
        !hasCandidateInvoiceDivergence(candidate, referenceYear, referenceMonth)
      );
    }

    return isCandidateInStatementReference(candidate, referenceYear, referenceMonth);
  });

  const exactMatchesWithSourceDescription = filterCandidatesBySourceDescription(
    exactMatches.filter(candidate => candidate.matchSource === 'TRANSACTION'),
    item.sourceDescription
  );
  // A re-upload still points to its original financial transaction, even when
  // the same statement text is also an alias for a projected recurring charge.
  if (exactMatchesWithSourceDescription.length) {
    const unique = exactMatchesWithSourceDescription.length === 1;
    return {
      status: unique ? 'OK' : 'SIMILAR',
      reason: unique ? 'EXACT' : 'AMBIGUOUS_EXACT',
      matchedTransactions: exactMatchesWithSourceDescription
    };
  }

  const mappedOccurrences = mappedTemplateId === undefined ? [] : candidates.filter(candidate =>
    candidate.fixedTemplateId === mappedTemplateId && isCandidateInStatementReference(candidate, referenceYear, referenceMonth)
  );
  if (mappedOccurrences.length) {
    const otherExact = exactMatches.filter(candidate => !mappedOccurrences.includes(candidate));
    const amountDiverges = mappedOccurrences.some(candidate => !candidate.amount.equals(amount));
    if (amountDiverges || otherExact.length || mappedOccurrences.length > 1) {
      return {
        status: 'SIMILAR',
        reason: otherExact.length || mappedOccurrences.length > 1 ? 'AMBIGUOUS_EXACT' : 'AMOUNT_DIVERGENCE',
        matchedTransactions: [...mappedOccurrences, ...otherExact]
      };
    }
    if (!exactMatches.length) {
      const projected = mappedOccurrences[0]!.matchSource === 'PROJECTED_FIXED';
      return {
        status: projected ? 'OK' : 'SIMILAR',
        reason: projected ? 'MAPPED_FIXED' : 'DATE_DIVERGENCE',
        matchedTransactions: mappedOccurrences
      };
    }
  }

  if (exactMatches.length === 1) {
    return {
      status: 'OK',
      reason: 'EXACT',
      matchedTransactions: exactMatches
    };
  }

  if (exactMatches.length > 1) {
    return {
      status: 'SIMILAR',
      reason: 'AMBIGUOUS_EXACT',
      matchedTransactions: exactMatches
    };
  }

  const amountDivergenceMatches = candidates.filter((candidate) => {
    if (!hasComparableAmountMatch(item, candidate, amount)) {
      return false;
    }

    if (parseDecimal(candidate.amount).equals(amount)) {
      return false;
    }

    const candidateInstallments = normalizeInstallmentSignature(
      candidate.installmentNumber,
      candidate.totalInstallments
    );
    const sameInstallmentSignature =
      candidateInstallments.installmentNumber === importInstallments.installmentNumber &&
      candidateInstallments.totalInstallments === importInstallments.totalInstallments;

    if (!sameInstallmentSignature) {
      return false;
    }

    if (!isCandidateInStatementReference(candidate, referenceYear, referenceMonth)) {
      return false;
    }

    if (item.datePrecision === 'PURCHASE_DATE' && item.purchaseDate) {
      return isSameCalendarDate(candidate.date, item.purchaseDate);
    }

    return true;
  });

  if (amountDivergenceMatches.length > 0) {
    return {
      status: 'SIMILAR',
      reason: 'AMOUNT_DIVERGENCE',
      matchedTransactions: amountDivergenceMatches
    };
  }

  const partialMatches = candidates.filter((candidate) => {
    if (!hasComparableAmountMatch(item, candidate, amount)) {
      return false;
    }

    const candidateInstallments = normalizeInstallmentSignature(
      candidate.installmentNumber,
      candidate.totalInstallments
    );
    const sameInstallmentSignature =
      candidateInstallments.installmentNumber === importInstallments.installmentNumber &&
      candidateInstallments.totalInstallments === importInstallments.totalInstallments;
    const sameStatementReference = isCandidateInStatementReference(
      candidate,
      referenceYear,
      referenceMonth
    );

    if (item.datePrecision === 'PURCHASE_DATE' && item.purchaseDate) {
      const purchaseDate = item.purchaseDate;
      const sameDate = isSameCalendarDate(candidate.date, purchaseDate);

      if (
        sameInstallmentSignature &&
        sameDate &&
        hasCandidateInvoiceDivergence(candidate, referenceYear, referenceMonth)
      ) {
        return true;
      }

      if (sameInstallmentSignature && !sameDate) {
        if (Math.abs(differenceInDays(candidate.date, purchaseDate)) <= 15) {
          return true;
        }

        if (item.kind === 'INSTALLMENT' && sameStatementReference) {
          return true;
        }

        return candidate.matchSource === 'PROJECTED_FIXED' && sameStatementReference;
      }

      if (!sameInstallmentSignature && sameDate) {
        return item.kind === 'INSTALLMENT'
          ? sameStatementReference
          : true;
      }

      return false;
    }

    if (
      sameInstallmentSignature &&
      hasCandidateInvoiceDivergence(candidate, referenceYear, referenceMonth)
    ) {
      return true;
    }

    return sameStatementReference && !sameInstallmentSignature;
  });

  if (partialMatches.length > 0) {
    const purchaseDate = item.purchaseDate;
    const hasInvoiceDivergence = partialMatches.some((candidate) => {
      const candidateInstallments = normalizeInstallmentSignature(
        candidate.installmentNumber,
        candidate.totalInstallments
      );

      return (
        candidateInstallments.installmentNumber === importInstallments.installmentNumber &&
        candidateInstallments.totalInstallments === importInstallments.totalInstallments &&
        hasCandidateInvoiceDivergence(candidate, referenceYear, referenceMonth)
      );
    });
    const reason =
      hasInvoiceDivergence
        ? 'INVOICE_DIVERGENCE'
        : item.datePrecision === 'PURCHASE_DATE' && purchaseDate
          ? partialMatches.some((candidate) => isSameCalendarDate(candidate.date, purchaseDate))
            ? 'INSTALLMENT_DIVERGENCE'
            : 'DATE_DIVERGENCE'
          : 'INSTALLMENT_DIVERGENCE';

    return {
      status: 'SIMILAR',
      reason,
      matchedTransactions: partialMatches
    };
  }

  return {
    status: 'PENDING',
    reason: 'NO_MATCH',
    matchedTransactions: []
  };
}

async function loadCandidateTransactions(params: {
  accountId: number;
  companyId: number;
  items: ParsedStatementItem[];
  targetReferenceYear: number;
  targetReferenceMonth: number;
  existingTx?: Prisma.TransactionClient;
}) {
  const db = params.existingTx ?? prisma;
  const { minDate, maxDate } = buildDateWindow(params.items);
  const target = {
    accountId: params.accountId, companyId: params.companyId,
    referenceYear: params.targetReferenceYear, referenceMonth: params.targetReferenceMonth, existingTx: params.existingTx
  };
  const [targetInvoiceCandidates, materializedTransactions, nearbyProjections, targetProjections] = await Promise.all([
    loadTargetInvoiceCandidates(target),
    db.financialTransaction.findMany({
      where: {
        companyId: params.companyId,
        OR: [
          {
            fromAccountId: params.accountId,
            type: TransactionType.EXPENSE
          },
          {
            toAccountId: params.accountId,
            type: TransactionType.INCOME,
            creditCardCreditKind: { not: null }
          }
        ],
        status: {
          not: TransactionStatus.CANCELED
        },
        archivedAt: null,
        isExternalCreditCardSettlement: false,
        date: {
          gte: minDate,
          lte: maxDate
        }
      },
      select: {
        id: true,
        description: true,
        amount: true,
        date: true,
        installmentNumber: true,
        totalInstallments: true,
        status: true,
        purchaseGroupId: true,
        recurringTransactionId: true,
        occurrenceKey: true,
        importSourceType: true,
        openFinanceCardMovementKey: true,
        importSourceDescription: true,
        type: true,
        creditCardCreditKind: true,
        creditCardInvoice: {
          select: {
            id: true,
            referenceYear: true,
            referenceMonth: true,
            status: true,
            dueDate: true
          }
        }
      },
      orderBy: [
        { date: 'desc' },
        { id: 'desc' }
      ]
    }),
    loadProjectedFixedCandidates({
      accountId: params.accountId,
      companyId: params.companyId,
      minDate,
      maxDate,
      existingTx: params.existingTx
    }),
    CreditCardInvoiceService.getReconciliationProjectedFixed(target)
  ]);

  const nearbyTargetKeys = new Set(nearbyProjections
    .filter(candidate => isCandidateInStatementReference(candidate, target.referenceYear, target.referenceMonth))
    .map(candidate => candidate.matchKey));
  const mergedCandidates = [
    ...targetInvoiceCandidates,
    ...materializedTransactions.map((candidate) => ({
      ...candidate,
      matchKey: `transaction:${candidate.id}`,
      matchSource: 'TRANSACTION' as const,
      direction:
        candidate.type === TransactionType.INCOME && candidate.creditCardCreditKind
          ? 'CREDIT' as const
          : 'DEBIT' as const,
      fixedTemplateId: candidate.recurringTransactionId
    })),
    // Use the invoice's own projection catalogue for this reference, including its
    // suppression of previously materialized occurrences that lack an occurrence key.
    ...nearbyProjections.filter(candidate => !isCandidateInStatementReference(candidate, target.referenceYear, target.referenceMonth)),
    ...targetProjections.map(transaction => {
      const candidate = mapInvoiceTransactionToCandidate({
        transaction,
        invoice: { id: null, referenceYear: target.referenceYear, referenceMonth: target.referenceMonth,
          status: transaction.invoiceStatus, dueDate: transaction.dueDate }
      });
      // The full catalogue is available for manual choices. An occurrence outside
      // the statement's ordinary search must have an explicit alias to enter the ranking.
      return { ...candidate, requiresFixedAlias: !nearbyTargetKeys.has(candidate.matchKey) };
    })
  ] as ExistingTransactionCandidate[];

  return Array.from(
    new Map(mergedCandidates.map((candidate) => [candidate.matchKey, candidate])).values()
  );
}

function mapInvoiceTransactionToCandidate(params: {
  transaction: any;
  invoice: {
    id: number | null;
    referenceYear: number;
    referenceMonth: number;
    status: CreditCardInvoiceStatus;
    dueDate: Date | string;
  };
}): ExistingTransactionCandidate {
  const isProjectedFixed = Boolean(
    params.transaction.isProjected ||
      params.transaction.isFixedProjection ||
      params.transaction.id === null
  );
  const dueDate = params.invoice.dueDate instanceof Date
    ? params.invoice.dueDate
    : new Date(params.invoice.dueDate);

  return {
    matchKey: isProjectedFixed
      ? `projected-fixed:${params.transaction.fixedTemplateId}:${params.transaction.occurrenceKey}`
      : `transaction:${params.transaction.id}`,
    matchSource: isProjectedFixed ? 'PROJECTED_FIXED' : 'TRANSACTION',
    id: isProjectedFixed ? null : params.transaction.id,
    fixedTemplateId: (isProjectedFixed ? params.transaction.fixedTemplateId : params.transaction.recurringTransactionId) ?? null,
    occurrenceKey: params.transaction.occurrenceKey ?? null,
    description: params.transaction.description,
    amount: new Prisma.Decimal(params.transaction.amount.toString()),
    direction:
      params.transaction.type === TransactionType.INCOME && params.transaction.creditCardCreditKind
        ? 'CREDIT'
        : 'DEBIT',
    date: new Date(params.transaction.date),
    installmentNumber: params.transaction.installmentNumber ?? null,
    totalInstallments: params.transaction.totalInstallments ?? null,
    status: isProjectedFixed
      ? TransactionStatus.PENDING
      : params.transaction.status,
    purchaseGroupId: params.transaction.purchaseGroupId ?? null,
    importSourceType: params.transaction.importSourceType ?? null,
    openFinanceCardMovementKey: params.transaction.openFinanceCardMovementKey ?? null,
    importSourceDescription: params.transaction.importSourceDescription ?? null,
    creditCardInvoice: {
      id: params.invoice.id ?? 0,
      referenceYear: params.invoice.referenceYear,
      referenceMonth: params.invoice.referenceMonth,
      status: params.invoice.status,
      dueDate
    }
  };
}

async function loadTargetInvoiceCandidates(params: {
  accountId: number;
  companyId: number;
  referenceYear: number;
  referenceMonth: number;
  existingTx?: Prisma.TransactionClient;
}) {
  if (params.existingTx) {
    const invoice = await params.existingTx.creditCardInvoice.findFirst({
      where: {
        accountId: params.accountId,
        account: { companyId: params.companyId },
        referenceYear: params.referenceYear,
        referenceMonth: params.referenceMonth
      },
      select: {
        id: true,
        referenceYear: true,
        referenceMonth: true,
        status: true,
        dueDate: true,
        transactions: {
          where: {
            OR: [
              { type: TransactionType.EXPENSE },
              {
                type: TransactionType.INCOME,
                creditCardCreditKind: { not: null }
              }
            ],
            status: { not: TransactionStatus.CANCELED },
            archivedAt: null,
            isExternalCreditCardSettlement: false
          },
          select: {
            id: true,
            description: true,
            amount: true,
            date: true,
            installmentNumber: true,
            totalInstallments: true,
            status: true,
            purchaseGroupId: true,
            importSourceType: true,
            openFinanceCardMovementKey: true,
            importSourceDescription: true,
            occurrenceKey: true,
            recurringTransactionId: true,
            type: true,
            creditCardCreditKind: true
          }
        }
      }
    });

    if (!invoice) {
      return [] as ExistingTransactionCandidate[];
    }

    return invoice.transactions.map((transaction) =>
      mapInvoiceTransactionToCandidate({ transaction, invoice })
    );
  }

  const invoice = await prisma.creditCardInvoice.findFirst({
    where: {
      accountId: params.accountId,
      account: {
        companyId: params.companyId
      },
      referenceYear: params.referenceYear,
      referenceMonth: params.referenceMonth
    },
    select: {
      id: true
    }
  });

  const invoiceDetail = invoice
    ? await CreditCardInvoiceService.getInvoiceById(invoice.id, params.companyId, false)
    : null;

  if (!invoiceDetail) {
    return [] as ExistingTransactionCandidate[];
  }

  return (invoiceDetail.transactions || [])
    .filter(
      (transaction) =>
        (!('status' in transaction) || transaction.status !== TransactionStatus.CANCELED) &&
        (!('archivedAt' in transaction) || !transaction.archivedAt) &&
        !transaction.isExternalCreditCardSettlement
    )
    .map((transaction) =>
      mapInvoiceTransactionToCandidate({
        transaction,
        invoice: {
          id: invoiceDetail.id ?? null,
          referenceYear: invoiceDetail.referenceYear,
          referenceMonth: invoiceDetail.referenceMonth,
          status: invoiceDetail.status as CreditCardInvoiceStatus,
          dueDate: invoiceDetail.dueDate
        }
      })
    );
}

async function loadProjectedFixedCandidates(params: {
  accountId: number;
  companyId: number;
  minDate: Date;
  maxDate: Date;
  existingTx?: Prisma.TransactionClient;
}) {
  const db = params.existingTx ?? prisma;
  const rangeStart = new Date(
    params.minDate.getFullYear(),
    params.minDate.getMonth(),
    1,
    12,
    0,
    0,
    0
  );
  const rangeEnd = new Date(
    params.maxDate.getFullYear(),
    params.maxDate.getMonth() + 1,
    0,
    12,
    0,
    0,
    0
  );

  const templates = await FixedTransactionService.getTemplatesForProjection({
    companyId: params.companyId,
    rangeStart,
    rangeEnd,
    accessibleAccountIds: [params.accountId]
  }, params.existingTx);

  const startCursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1, 12, 0, 0, 0);
  const endCursor = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1, 12, 0, 0, 0);
  const projectedCandidates: Array<{
    templateId: number;
    description: string;
    amount: Prisma.Decimal;
    occurrenceDate: Date;
    occurrenceKey: string;
    referenceYear: number;
    referenceMonth: number;
    dueDate: Date | null;
    invoiceStatus: CreditCardInvoiceStatus | null;
  }> = [];

  for (const template of templates) {
    if (!FixedTransactionService.isCreditCardFixedExpenseTemplate(template)) {
      continue;
    }

    if (template.fromAccountId !== params.accountId) {
      continue;
    }

    let cursor = new Date(startCursor);

    while (cursor <= endCursor) {
      const occurrenceDate = FixedTransactionService.buildVirtualDateForMonth(
        template,
        cursor.getFullYear(),
        cursor.getMonth()
      );

      if (template.startDate <= occurrenceDate && (!template.endDate || template.endDate >= occurrenceDate)) {
        const occurrenceKey = buildOccurrenceKeyValue(template.id, occurrenceDate);
        const invoiceReference =
          template.fromAccount?.statementClosingDay && template.fromAccount?.statementDueDay
            ? resolveCreditCardInvoiceReference(
                occurrenceDate,
                template.fromAccount.statementClosingDay,
                template.fromAccount.statementDueDay
              )
            : null;

        projectedCandidates.push({
          templateId: template.id,
          description: template.description,
          amount: new Prisma.Decimal(template.amount.toString()),
          occurrenceDate,
          occurrenceKey,
          referenceYear: invoiceReference?.referenceYear || occurrenceDate.getFullYear(),
          referenceMonth: invoiceReference?.referenceMonth || occurrenceDate.getMonth() + 1,
          dueDate: invoiceReference?.dueDate || null,
          invoiceStatus: invoiceReference
            ? resolveCreditCardInvoiceStatus(invoiceReference.closingDate, false)
            : null
        });
      }

      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1, 12, 0, 0, 0);
    }
  }

  if (projectedCandidates.length === 0) {
    return [] as ExistingTransactionCandidate[];
  }

  const existingOccurrences = await db.financialTransaction.findMany({
    where: {
      companyId: params.companyId,
      occurrenceKey: {
        in: projectedCandidates.map((candidate) => candidate.occurrenceKey)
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

  return projectedCandidates
    .filter((candidate) => !existingOccurrenceKeys.has(candidate.occurrenceKey))
    .map((candidate) => ({
      matchKey: `projected-fixed:${candidate.templateId}:${candidate.occurrenceKey}`,
      matchSource: 'PROJECTED_FIXED' as const,
      id: null,
      fixedTemplateId: candidate.templateId,
      occurrenceKey: candidate.occurrenceKey,
      description: candidate.description,
      amount: candidate.amount,
      direction: 'DEBIT' as const,
      date: candidate.occurrenceDate,
      installmentNumber: null,
      totalInstallments: null,
      status: TransactionStatus.PENDING,
      purchaseGroupId: null,
      importSourceDescription: null,
      creditCardInvoice: {
        id: 0,
        referenceYear: candidate.referenceYear,
        referenceMonth: candidate.referenceMonth,
        status: candidate.invoiceStatus || CreditCardInvoiceStatus.OPEN,
        dueDate: candidate.dueDate
      }
    }));
}

async function ensureCreditCardAccount(
  accountId: number,
  companyId: number,
  existingTx?: Prisma.TransactionClient,
  openFinance = false
) {
  const account = await (existingTx ?? prisma).financialAccount.findFirst({
    where: {
      id: accountId,
      companyId,
      type: AccountType.CREDIT_CARD
    },
    select: {
      id: true,
      name: true,
      type: true,
      statementClosingDay: true,
      statementDueDay: true,
      bankName: true,
      bankCode: true,
      bank: {
        select: {
          code: true,
          name: true
        }
      }
    }
  });

  if (!account) {
    throw new Error('Cartao de credito nao encontrado');
  }

  if (openFinance) return { ...account, reconciliationSourceType: 'OPEN_FINANCE' as const };

  const normalizedBankCode = normalizeComparableText(account.bank?.code || account.bankCode);
  const normalizedBankName = normalizeComparableText(account.bank?.name || account.bankName);

  if (
    (
      normalizedBankCode !== CAIXA_BANK_CODE &&
      !normalizedBankName.includes('CAIXA ECONOMICA FEDERAL')
    ) &&
    (
      normalizedBankCode !== BRADESCO_BANK_CODE &&
      !normalizedBankName.includes('BRADESCO')
    ) &&
    (
      normalizedBankCode !== NUBANK_BANK_CODE &&
      !normalizedBankName.includes('NUBANK')
    )
  ) {
    throw new Error(
      'Conciliacao de fatura disponivel apenas para cartoes Caixa, Bradesco e Nubank neste momento'
    );
  }

  return {
    ...account,
    reconciliationSourceType:
      normalizedBankCode === BRADESCO_BANK_CODE || normalizedBankName.includes('BRADESCO')
        ? 'BRADESCO_CSV'
        : normalizedBankCode === NUBANK_BANK_CODE || normalizedBankName.includes('NUBANK')
          ? 'NUBANK_CSV'
          : 'CAIXA_PDF'
  } as typeof account & {
    reconciliationSourceType: CreditCardReconciliationSourceType;
  };
}

function buildImportedStatementInvoiceReference(
  targetReference: StatementTargetReference,
  account: {
    id: number;
    statementClosingDay: number | null;
    statementDueDay: number | null;
  }
) {
  if (!account.statementClosingDay || !account.statementDueDay) {
    throw new Error('Cartao de credito sem fechamento e vencimento configurados');
  }

  return {
    ...buildCreditCardInvoiceReferenceForMonth(
      targetReference.referenceYear,
      targetReference.referenceMonth,
      account.statementClosingDay,
      account.statementDueDay
    ),
    accountId: account.id
  };
}

function emptyCategorySuggestion(): CreditCardReconciliationCategorySuggestion {
  return {
    categoryId: null, categoryName: null, categoryColor: null, categoryIcon: null, source: null, reason: null
  };
}

function previewMatchUsage(items: ReconciliationPreviewItem[]) {
  const usage = new Map<string, number>();
  for (const item of items) {
    for (const { matchKey } of item.matchedTransactions) usage.set(matchKey, (usage.get(matchKey) ?? 0) + 1);
  }
  return usage;
}

function buildPreviewItems(
  statement: ParsedStatement,
  candidates: ExistingTransactionCandidate[],
  categorySuggestions: Map<string, CreditCardReconciliationCategorySuggestion>,
  fixedDescriptionAliases: FixedDescriptionAliasMap,
  historyByItemId: Map<string, CreditCardDescriptionHistoryOption[]> = new Map(),
  manualFixedByItemId?: ReadonlyMap<string, string>
): ReconciliationPreviewItem[] {
  const claimedKeys = new Set(manualFixedByItemId?.values());
  const fixedByKey = new Map(candidates.filter(candidate =>
    claimedKeys.has(candidate.matchKey) && candidate.fixedTemplateId &&
    isCandidateInStatementReference(candidate, statement.referenceYear, statement.referenceMonth)
  ).map(candidate => [candidate.matchKey, candidate]));
  const availableCandidates = claimedKeys.size
    ? candidates.filter(candidate => candidate.matchSource === 'TRANSACTION' || !claimedKeys.has(candidate.matchKey))
    : candidates;
  const items: ReconciliationPreviewItem[] = statement.items.map((item) => {
    const chosenKey = manualFixedByItemId?.get(item.id);
    const chosen = chosenKey ? fixedByKey.get(chosenKey) : undefined;
    let classification: MatchClassification;
    if (chosen) {
      const equal = chosen.amount.equals(parseDecimal(item.amount));
      classification = {
        status: equal ? 'OK' : 'SIMILAR', reason: equal ? 'MAPPED_FIXED' : 'AMOUNT_DIVERGENCE',
        matchedTransactions: [chosen]
      };
    } else if (chosenKey) {
      // Never replace a saved human choice with the next match in the ranking.
      classification = { status: 'PENDING', reason: 'NO_MATCH', matchedTransactions: [] };
    } else {
      classification = classifyMatches(
        item, availableCandidates, statement.referenceYear, statement.referenceMonth, fixedDescriptionAliases
      );
    }

    const historyOptions = historyByItemId.get(item.id) || [];
    const preferredOption = historyOptions[0];
    const historicalMatches = historyOptions.length === 1 && classification.reason === 'AMBIGUOUS_EXACT'
      ? classification.matchedTransactions.filter(candidate =>
          candidate.matchSource === 'TRANSACTION' &&
          normalizeCreditCardHistoryDescription(candidate.description) ===
            normalizeCreditCardHistoryDescription(preferredOption.description))
      : [];
    const emptySuggestion = emptyCategorySuggestion();
    let categorySuggestion = categorySuggestions.get(item.id) || emptySuggestion;
    if (preferredOption && item.canImport) {
      categorySuggestion = {
        ...emptySuggestion,
        fromConfirmedHistory: true,
        categoryId: preferredOption.categoryId,
        categoryName: preferredOption.categoryName,
        source: preferredOption.categoryId ? 'HISTORY' : null,
        reason: preferredOption.categoryId ? 'Categoria confirmada anteriormente para esta descrição de fatura.' : null
      };
    }
    return {
      id: item.id,
      sequence: item.sequence,
      status: classification.status,
      ...(item.openFinance && { openFinance: item.openFinance }),
      reason: classification.reason,
      kind: item.kind,
      direction: item.direction,
      amount: item.amount,
      signedAmount: item.signedAmount,
      purchaseDate: formatIsoDate(item.purchaseDate),
      datePrecision: item.datePrecision,
      installmentNumber: item.installmentNumber,
      totalInstallments: item.totalInstallments,
      sourceDescription: item.sourceDescription,
      sourceSection: item.sourceSection,
      cardSuffix: item.cardSuffix,
      canImport: item.canImport,
      canImportAsCredit: item.canImportAsCredit,
      nonImportableReason: item.nonImportableReason,
      categorySuggestion,
      historyOptions,
      historySuggestedMatchKey: historicalMatches.length === 1 ? historicalMatches[0].matchKey : null,
      matchedTransactions: classification.matchedTransactions.map(toPreviewMatchTransaction)
    };
  });
  if (items.some(item => item.historySuggestedMatchKey)) {
    const usage = previewMatchUsage(items);
    for (const item of items) {
      const key = item.historySuggestedMatchKey;
      if (!key) continue;
      if (usage.get(key) !== 1) {
        item.historySuggestedMatchKey = null;
        continue;
      }
      item.matchedTransactions.sort((a, b) => Number(b.matchKey === key) - Number(a.matchKey === key));
    }
  }
  return items;
}

function buildPreviewSummary(items: ReconciliationPreviewItem[]) {
  const okItems = items.filter((item) => item.status === 'OK');
  const similarItems = items.filter((item) => item.status === 'SIMILAR');
  const pendingItems = items.filter((item) => item.status === 'PENDING');
  const notImportableItems = items.filter((item) => item.status === 'NOT_IMPORTABLE');
  const importableItems = items.filter((item) => item.canImport);

  const sumItems = (entries: ReconciliationPreviewItem[]) =>
    entries.reduce((sum, entry) => sum.plus(parseDecimal(entry.signedAmount)), new Prisma.Decimal(0)).toString();

  return {
    totalItems: items.length,
    okCount: okItems.length,
    similarCount: similarItems.length,
    pendingCount: pendingItems.length,
    notImportableCount: notImportableItems.length,
    importableCount: importableItems.length,
    importableAmount: sumItems(importableItems),
    okAmount: sumItems(okItems),
    similarAmount: sumItems(similarItems),
    pendingAmount: sumItems(pendingItems),
    notImportableAmount: sumItems(notImportableItems)
  };
}

function buildValueComparison(
  statement: ParsedStatement,
  items: ReconciliationPreviewItem[],
  candidates: ExistingTransactionCandidate[]
): ReconciliationValueComparison {
  const zero = () => new Prisma.Decimal(0);
  const sumAmounts = <T>(entries: T[], resolveAmount: (entry: T) => Prisma.Decimal) =>
    entries.reduce((sum, entry) => sum.plus(resolveAmount(entry)), zero());
  const targetCandidates = candidates.filter((candidate) =>
    isCandidateInStatementReference(
      candidate,
      statement.referenceYear,
      statement.referenceMonth
    )
  );
  const targetCandidatesByKey = new Map(
    targetCandidates.map((candidate) => [candidate.matchKey, candidate])
  );
  const targetMatchesByItemId = new Map(
    items.map((item) => [
      item.id,
      item.matchedTransactions.filter((match) => targetCandidatesByKey.has(match.matchKey))
    ])
  );
  const potentialMatchUsage = new Map<string, number>();

  for (const matches of targetMatchesByItemId.values()) {
    for (const match of matches) {
      potentialMatchUsage.set(
        match.matchKey,
        (potentialMatchUsage.get(match.matchKey) || 0) + 1
      );
    }
  }

  const comparableItems = items.filter((item) => item.canImport || item.canImportAsCredit);
  const missingItems: ReconciliationValueComparisonItem[] = [];
  const ambiguousItems: ReconciliationValueComparisonItem[] = [];
  const amountDivergences: ReconciliationValueComparisonMatch[] = [];
  const pairedCandidateKeys = new Set<string>();
  let pairedCount = 0;
  let exactAmountCount = 0;

  for (const item of comparableItems) {
    const matches = targetMatchesByItemId.get(item.id) || [];
    if (matches.length === 0) {
      missingItems.push({
        itemId: item.id,
        description: item.sourceDescription,
        amount: item.signedAmount
      });
      continue;
    }

    const match = matches.length === 1 ? matches[0] : null;
    if (!match || potentialMatchUsage.get(match.matchKey) !== 1) {
      ambiguousItems.push({
        itemId: item.id,
        description: item.sourceDescription,
        amount: item.signedAmount
      });
      continue;
    }

    const candidate = targetCandidatesByKey.get(match.matchKey);
    if (!candidate) {
      missingItems.push({
        itemId: item.id,
        description: item.sourceDescription,
        amount: item.signedAmount
      });
      continue;
    }

    pairedCount += 1;
    pairedCandidateKeys.add(candidate.matchKey);
    const candidateAmount = candidate.direction === 'CREDIT'
      ? candidate.amount.negated()
      : candidate.amount;
    const difference = candidateAmount.minus(parseDecimal(item.signedAmount));
    if (difference.isZero()) {
      exactAmountCount += 1;
      continue;
    }

    amountDivergences.push({
      itemId: item.id,
      sourceDescription: item.sourceDescription,
      fileAmount: item.signedAmount,
      zenitAmount: candidateAmount.toString(),
      differenceAmount: difference.toString(),
      matchKey: candidate.matchKey,
      transactionId: candidate.id,
      transactionDescription: candidate.description
    });
  }

  const extraCandidates = targetCandidates.filter(
    (candidate) =>
      !pairedCandidateKeys.has(candidate.matchKey) &&
      !potentialMatchUsage.has(candidate.matchKey)
  );
  const extraItems = extraCandidates.map((candidate) => ({
    matchKey: candidate.matchKey,
    transactionId: candidate.id,
    description: candidate.description,
    amount: candidate.direction === 'CREDIT'
      ? candidate.amount.negated().toString()
      : candidate.amount.toString()
  }));
  const comparableAmount = sumAmounts(comparableItems, (item) => parseDecimal(item.signedAmount));
  const debitItems = items.filter(
    (item) => item.direction === 'DEBIT' && item.kind !== 'BALANCE' && item.kind !== 'PAYMENT'
  );
  const creditItems = items.filter(
    (item) => item.direction === 'CREDIT' && item.kind !== 'PAYMENT' && item.kind !== 'BALANCE'
  );
  const paymentItems = items.filter((item) => item.kind === 'PAYMENT');
  const balanceItems = items.filter((item) => item.kind === 'BALANCE');
  const zenitTotal = sumAmounts(
    targetCandidates,
    (candidate) => candidate.direction === 'CREDIT' ? candidate.amount.negated() : candidate.amount
  );
  const difference = zenitTotal.minus(comparableAmount);
  const amountDivergenceTotal = sumAmounts(
    amountDivergences,
    (entry) => parseDecimal(entry.differenceAmount)
  );
  const missingTotal = sumAmounts(missingItems, (entry) => parseDecimal(entry.amount));
  const extraTotal = sumAmounts(extraItems, (entry) => parseDecimal(entry.amount));
  const explainedDifference = amountDivergenceTotal.plus(extraTotal).minus(missingTotal);
  const unexplainedDifference = difference.minus(explainedDifference);
  const hasCompositionDifference =
    amountDivergences.length > 0 || missingItems.length > 0 || extraItems.length > 0;
  const status: ReconciliationValueComparisonStatus =
    ambiguousItems.length > 0 || !unexplainedDifference.isZero()
      ? 'UNEXPLAINED'
      : difference.isZero() && !hasCompositionDifference
        ? 'MATCHED'
        : 'EXPLAINED';

  return {
    status,
    file: {
      reportedTotalAmount: statement.sourceType === 'NUBANK_CSV' || statement.sourceType === 'NUBANK_OFX'
        ? null
        : statement.totalAmount,
      comparableAmount: comparableAmount.toString(),
      debitAmount: sumAmounts(debitItems, (item) => parseDecimal(item.amount)).toString(),
      creditAmount: sumAmounts(creditItems, (item) => parseDecimal(item.amount)).toString(),
      paymentAmount: sumAmounts(paymentItems, (item) => parseDecimal(item.amount)).toString(),
      balanceAmount: sumAmounts(balanceItems, (item) => parseDecimal(item.amount)).toString(),
      netAmount: statement.parsedNetAmount,
      comparableItemCount: comparableItems.length,
      creditCount: creditItems.length,
      paymentCount: paymentItems.length
    },
    zenit: {
      totalAmount: zenitTotal.toString(),
      itemCount: targetCandidates.length
    },
    differenceAmount: difference.toString(),
    absoluteDifferenceAmount: difference.abs().toString(),
    explainedDifferenceAmount: explainedDifference.toString(),
    unexplainedDifferenceAmount: unexplainedDifference.toString(),
    pairedCount,
    exactAmountCount,
    amountDivergenceCount: amountDivergences.length,
    missingCount: missingItems.length,
    extraCount: extraItems.length,
    ambiguousCount: ambiguousItems.length,
    amountDivergences,
    missingItems,
    extraItems,
    ambiguousItems
  };
}

// Only server-side Pluggy reads produce these snapshots. File uploads never accept this type.
function parseOpenFinanceStatement(
  snapshot: CardSnapshot,
  fileName: string | null,
  target: StatementTargetReference,
  account: { id: number; statementClosingDay: number | null; statementDueDay: number | null }
): ParsedStatement {
  const expected = buildImportedStatementInvoiceReference(target, account).dueDate;
  if (snapshot.provisional && (target.referenceYear !== snapshot.referenceYear ||
      target.referenceMonth !== snapshot.referenceMonth)) {
    throw new Error('A conciliação provisória pertence a outra fatura do Cash.');
  }
  const dueDate = snapshot.provisional ? expected : parseYyyyMmDd(snapshot.dueDate);
  if (dueDate.getFullYear() !== expected.getFullYear() || dueDate.getMonth() !== expected.getMonth()) {
    throw new Error('A fatura selecionada não corresponde ao mês de vencimento previsto no Cash.');
  }
  const items: ParsedStatementItem[] = snapshot.items.map((row, index) => {
    const signed = parseDecimal(row.amount);
    const direction = signed.isNegative() ? 'CREDIT' : 'DEBIT';
    const amount = signed.abs().toString();
    const sourceDescription = row.description.trim() || row.openFinance.descriptionRaw?.trim() || 'Lançamento do cartão';
    const isPayment = direction === 'CREDIT' && (
      /^(?:BILL_PAYMENT|CREDIT_CARD_PAYMENT|PAYMENT|PAGAMENTO|PAGAMENTO_FATURA)$/i.test(row.openFinance.operationType || '') ||
      /^(?:PAG(?:TO|AMENTO)?[ ._-]*(?:DE |DA )?FAT(?:URA)?\b|PGTO\b|PAGTO\b|PAGAMENTO RECEBIDO)/.test(normalizeComparableText(sourceDescription))
    );
    const isInstallment = direction === 'DEBIT' && !!row.installmentNumber && !!row.totalInstallments &&
      row.totalInstallments > 1 && row.installmentNumber <= row.totalInstallments;
    const kind = isPayment ? 'PAYMENT' : classifyItemKind('STATEMENT', sourceDescription, direction, isInstallment);
    const date = parseYyyyMmDd(row.purchaseDate || row.date);
    const missingOriginalDate = isInstallment && !row.purchaseDate && row.installmentNumber! > 1;
    return {
      id: row.id,
      sequence: index + 1,
      kind,
      direction,
      amount,
      signedAmount: signed.toString(),
      purchaseDate: missingOriginalDate ? null : date,
      createDate: missingOriginalDate ? addMonthsClamped(date, 1 - row.installmentNumber!) : date,
      datePrecision: missingOriginalDate ? 'STATEMENT_REFERENCE' : 'PURCHASE_DATE',
      installmentNumber: isInstallment ? row.installmentNumber : null,
      totalInstallments: isInstallment ? row.totalInstallments : null,
      sourceDescription,
      sourceSection: getStatementSourceSection(kind),
      cardSuffix: null,
      ...resolveImportabilityWithAmount(kind, direction, amount),
      rawLine: sourceDescription,
      openFinance: row.openFinance
    };
  });
  return {
    ...target, sourceType: 'OPEN_FINANCE', fileName, dueDate, totalAmount: snapshot.totalAmount,
    parsedNetAmount: items.reduce((sum, item) => sum.plus(item.signedAmount), new Prisma.Decimal(0)).toString(),
    openFinance: snapshot.provisional
      ? { provisional: true, unavailableCount: items.filter(item => item.openFinance?.unavailable).length }
      : { billKey: snapshot.billKey },
    items
  };
}

async function parseStatementFromSource(params: {
  sourceType: CreditCardReconciliationSourceType;
  fileBase64: string;
  fileName?: string | null;
  target: StatementTargetReference;
  account: { id: number; statementClosingDay: number | null; statementDueDay: number | null };
}) {
  if (params.sourceType === 'OPEN_FINANCE') {
    const snapshot: CardSnapshot = JSON.parse(decodeBase64File(params.fileBase64).toString('utf8'));
    return parseOpenFinanceStatement(snapshot, params.fileName ?? null, params.target, params.account);
  }
  if (params.sourceType === 'CAIXA_PDF') {
    const buffer = decodeBase64File(params.fileBase64);
    const isPdfBuffer = buffer.subarray(0, 4).toString('ascii') === '%PDF';

    if (isPdfBuffer) {
      const pdfResult = await pdfParse(buffer);
      return parseCaixaStatementText(pdfResult.text, params.fileName ?? null);
    }

    return parseCaixaOpenStatementText(buffer.toString('utf8'), params.fileName ?? null);
  }

  if (params.sourceType === 'BRADESCO_CSV') {
    const buffer = decodeBase64File(params.fileBase64);
    return parseBradescoStatementText(buffer.toString('latin1'), params.fileName ?? null);
  }

  if (params.sourceType === 'NUBANK_CSV') {
    const buffer = decodeBase64File(params.fileBase64);
    return parseNubankStatementText(buffer.toString('utf8'), params.fileName ?? null);
  }

  if (params.sourceType === 'NUBANK_OFX') {
    return parseNubankOfxStatement(decodeBase64File(params.fileBase64), params.fileName ?? null);
  }

  throw new Error('Fonte de conciliacao nao suportada');
}

function normalizeCreatedTransactions(
  transaction: Awaited<ReturnType<typeof FinancialTransactionService.createTransaction>>
) {
  return Array.isArray(transaction) ? transaction : [transaction];
}

// Rank only candidates that the card rules have already admitted. In particular, a
// frequently used name must never promote a fuzzy match to EXACT or change a fixed bill.
function sharedHistoryMatch(
  item: ReconciliationPreviewItem,
  history: ConfirmedExpenseHistory,
  usage: ReadonlyMap<string, number>,
  availableMatchKeys?: ReadonlySet<string>
) {
  if (item.status !== 'SIMILAR' || item.operationalMatchState || item.openFinance?.unavailable ||
      (item.reason !== 'AMBIGUOUS_EXACT' && item.reason !== 'DATE_DIVERGENCE') ||
      item.matchedTransactions.some(match => match.fixedTemplateId || match.matchSource !== 'TRANSACTION')) return;

  const matches = item.matchedTransactions.filter(match => sameHistoryDescription(match.description, history.description));
  if (matches.length !== 1) return;
  const [target] = matches;
  if (target.id === null || usage.get(target.matchKey) !== 1 ||
      (availableMatchKeys && !availableMatchKeys.has(target.matchKey)) ||
      !parseDecimal(target.amount).equals(item.amount) ||
      (target.installmentNumber ?? 1) !== (item.installmentNumber ?? 1) ||
      (target.totalInstallments ?? 1) !== (item.totalInstallments ?? 1)) return;
  return {
    historySuggestedMatchKey: target.matchKey,
    matchHistoryReason: history.reason,
    matchedTransactions: [target, ...item.matchedTransactions.filter(match => match !== target)]
  };
}

export async function addReconciliationDescriptionSuggestions(
  items: ReconciliationPreviewItem[],
  context: { companyId: number; userId: number; existingTx?: Prisma.TransactionClient },
  availableMatchKeys?: ReadonlySet<string>
): Promise<ReconciliationPreviewItem[]> {
  const expenseSources = [...new Set(items.filter(item => item.canImport).map(item => item.sourceDescription))];
  let history = new Map<string, ConfirmedExpenseHistory>();
  let descriptions = new Map<string, string>();
  let categories: Awaited<ReturnType<typeof loadExpenseCategoriesByDescription>> = new Map();
  const warn = (error: unknown) => logger.warn('Histórico de sugestões indisponível na conciliação de cartão', {
    errorType: error instanceof Error ? error.name : 'UnknownError'
  });
  if (expenseSources.length) {
    try {
      history = await loadConfirmedExpenseHistory({ ...context, sourceDescriptions: expenseSources });
    } catch (error) {
      warn(error);
    }
  }
  // Preserve the previous last-confirmation lookup for sparse history and credits.
  const sourceDescriptions = [...new Set(items
    .filter(item => item.canImportAsCredit || (item.canImport && !history.has(item.sourceDescription)))
    .map(item => item.sourceDescription))];
  const shared = (item: ReconciliationPreviewItem) => item.canImport ? history.get(item.sourceDescription) : undefined;
  const expenseName = (item: ReconciliationPreviewItem) =>
    item.canImport ? shared(item)?.description ?? descriptions.get(item.sourceDescription) ?? item.historyOptions?.[0]?.description : undefined;
  try {
    if (sourceDescriptions.length) descriptions = await loadReconciliationDescriptionSuggestions({ ...context, sourceDescriptions });
    const names = [...new Set(items.map(expenseName).filter((name): name is string => !!name?.trim()))];
    if (names.length) categories = await loadExpenseCategoriesByDescription({ ...context, descriptions: names });
  } catch (error) {
    warn(error);
  }

  const usage = history.size ? previewMatchUsage(items) : new Map<string, number>();
  return items.map(item => {
    const evidence = shared(item);
    const category = categories.get(expenseName(item) ?? '');
    const count = category?.descriptionFrequency;
    const differentLocalName = evidence && item.categorySuggestion.fromConfirmedHistory &&
      !sameHistoryDescription(item.historyOptions?.[0]?.description ?? '', evidence.description);
    return {
      ...item,
      ...(evidence && { descriptionHistoryReason: evidence.reason, ...sharedHistoryMatch(item, evidence, usage, availableMatchKeys) }),
      suggestedDescription: item.canImport || item.canImportAsCredit
        ? evidence?.description ?? descriptions.get(item.sourceDescription) ?? null
        : null,
      categorySuggestion: category ? {
        ...category,
        source: 'HISTORY' as const,
        reason: `Categoria usada em ${count} ${count === 1 ? 'lançamento' : 'lançamentos'} com esta descrição.`
      } : differentLocalName ? emptyCategorySuggestion() : item.categorySuggestion
    };
  });
}

export default class CreditCardStatementReconciliationService {
  static async buildPreview(params: {
    accountId: number;
    companyId: number;
    userId?: number;
    sourceType: CreditCardReconciliationSourceType;
    targetReferenceYear: number;
    targetReferenceMonth: number;
    fileBase64: string;
    fileName?: string | null;
    categorySuggestionsByItemId?: Record<string, CreditCardReconciliationCategorySuggestion>;
    manualFixedByItemId?: ReadonlyMap<string, string>;
    existingTx?: Prisma.TransactionClient;
  }): Promise<ReconciliationPreviewResult> {
    const account = await ensureCreditCardAccount(
      params.accountId,
      params.companyId,
      params.existingTx,
      params.sourceType === 'OPEN_FINANCE'
    );

    if (!isCompatibleReconciliationSource(params.sourceType, account.reconciliationSourceType)) {
      throw new Error('Fonte de conciliacao incompativel com o banco do cartao');
    }

    const parsedStatement = await parseStatementFromSource({
      account,
      target: { referenceYear: params.targetReferenceYear, referenceMonth: params.targetReferenceMonth },
      sourceType: params.sourceType,
      fileBase64: params.fileBase64,
      fileName: params.fileName
    });
    const statement = applyTargetReferenceToStatement(parsedStatement, {
      referenceYear: params.targetReferenceYear,
      referenceMonth: params.targetReferenceMonth
    });
    const [candidates, historyByItemId, fixedDescriptionAliases] = await Promise.all([
      loadCandidateTransactions({
        accountId: params.accountId,
        companyId: params.companyId,
        items: statement.items,
        targetReferenceYear: statement.referenceYear,
        targetReferenceMonth: statement.referenceMonth,
        existingTx: params.existingTx
      }),
      loadCreditCardDescriptionHistory({
        accountId: params.accountId,
        companyId: params.companyId,
        sourceType: params.sourceType,
        targetReferenceYear: statement.referenceYear,
        targetReferenceMonth: statement.referenceMonth,
        items: statement.items,
        existingTx: params.existingTx
      }),
      loadFixedDescriptionAliases({
        accountId: params.accountId,
        companyId: params.companyId,
        sourceType: params.sourceType,
        items: statement.items,
        existingTx: params.existingTx
      })
    ]);
    const categorySuggestions = new Map(Object.entries(params.categorySuggestionsByItemId || {}));
    const unresolved = statement.items.filter(item =>
      item.canImport && !historyByItemId.get(item.id)?.length &&
      (!categorySuggestions.has(item.id) || categorySuggestions.get(item.id)?.fromConfirmedHistory)
    );
    if (unresolved.length) {
      const fallback = await CreditCardReconciliationCategorySuggestionService.suggestForItems({
        companyId: params.companyId,
        accountId: params.accountId,
        items: unresolved,
        existingTx: params.existingTx,
        allowAi: params.sourceType !== 'OPEN_FINANCE' && !params.categorySuggestionsByItemId
      });
      for (const item of unresolved) {
        categorySuggestions.delete(item.id);
        const suggestion = fallback.get(item.id);
        if (suggestion) categorySuggestions.set(item.id, suggestion);
      }
    }
    const items = buildPreviewItems(
      statement,
      candidates,
      categorySuggestions,
      fixedDescriptionAliases,
      historyByItemId,
      params.manualFixedByItemId
    );

    return {
      statement: {
        sourceType: statement.sourceType,
        ...(statement.openFinance && { openFinance: statement.openFinance }),
        fileName: statement.fileName,
        dueDate: statement.dueDate.toISOString(),
        totalAmount: statement.totalAmount,
        parsedNetAmount: statement.parsedNetAmount,
        referenceYear: statement.referenceYear,
        referenceMonth: statement.referenceMonth
      },
      summary: buildPreviewSummary(items),
      valueComparison: buildValueComparison(statement, items, candidates),
      items: params.userId === undefined ? items : await addReconciliationDescriptionSuggestions(items, {
        companyId: params.companyId, userId: params.userId, existingTx: params.existingTx
      })
    };
  }

  static async commit(params: {
    accountId: number;
    companyId: number;
    userId: number;
    sourceType: CreditCardReconciliationSourceType;
    targetReferenceYear: number;
    targetReferenceMonth: number;
    fileBase64: string;
    fileName?: string | null;
    allowExternalSettlement?: boolean;
    allowPaidInvoiceSettlement?: boolean;
    existingTx?: Prisma.TransactionClient;
    deferPostCommitEffects?: boolean;
    forceImportItemIds?: string[];
    forceLinkFixedItemIds?: string[];
    claimedFixedOccurrences?: ReadonlyMap<string, string | null>;
    selectedItems: Array<{
      itemId: string;
      action?: 'IMPORT' | 'IMPORT_CREDIT' | 'LINK_FIXED';
      fixedTemplateId?: number;
      fixedTransactionId?: number;
      applyStatementAmount?: true;
      keepCashAmount?: string;
      occurrenceKey?: string;
      description?: string;
      categoryId?: number;
      creditKind?: CreditCardCreditKind;
      refundOfTransactionId?: number;
    }>;
  }): Promise<ReconciliationCommitResult> {
    const account = await ensureCreditCardAccount(
      params.accountId,
      params.companyId,
      params.existingTx,
      params.sourceType === 'OPEN_FINANCE'
    );

    if (!isCompatibleReconciliationSource(params.sourceType, account.reconciliationSourceType)) {
      throw new Error('Fonte de conciliacao incompativel com o banco do cartao');
    }

    const parsedStatement = await parseStatementFromSource({
      account,
      target: { referenceYear: params.targetReferenceYear, referenceMonth: params.targetReferenceMonth },
      sourceType: params.sourceType,
      fileBase64: params.fileBase64,
      fileName: params.fileName
    });
    const statement = applyTargetReferenceToStatement(parsedStatement, {
      referenceYear: params.targetReferenceYear,
      referenceMonth: params.targetReferenceMonth
    });
    const selectedItemsInput = Array.from(
      new Map(params.selectedItems.map((item) => [item.itemId, item])).values()
    );
    const selectedItemIds = selectedItemsInput.map((item) => item.itemId);
    const forceImportItemIds = new Set(params.forceImportItemIds || []);
    const forceLinkFixedItemIds = new Set(params.forceLinkFixedItemIds || []);
    const selectedItems = statement.items.filter((item) => selectedItemIds.includes(item.id));
    const importedStatementInvoiceReference = buildImportedStatementInvoiceReference(
      {
        referenceYear: statement.referenceYear,
        referenceMonth: statement.referenceMonth
      },
      account
    );
    const results: ReconciliationCommitResult['results'] = [];
    let candidates = await loadCandidateTransactions({
      accountId: params.accountId,
      companyId: params.companyId,
      items: statement.items,
      targetReferenceYear: statement.referenceYear,
      targetReferenceMonth: statement.referenceMonth,
      existingTx: params.existingTx
    });
    const fixedDescriptionAliases = await loadFixedDescriptionAliases({
      accountId: params.accountId,
      companyId: params.companyId,
      sourceType: params.sourceType,
      items: statement.items,
      existingTx: params.existingTx
    });

    const selectedProjections = candidates.filter(candidate => candidate.matchSource === 'PROJECTED_FIXED' &&
      isCandidateInStatementReference(candidate, statement.referenceYear, statement.referenceMonth));
    const claimedOccurrences = new Map(params.claimedFixedOccurrences);
    const requestOrder = new Map(selectedItemIds.map((id, index) => [id, index]));
    // Resolve the chosen projections before checking imports for duplicates, even when the
    // caller submitted a charge first. Actual transactions remain evidence throughout the batch.
    const processingOrder = [
      ...selectedItemsInput.filter(input => input.action === 'LINK_FIXED'),
      ...selectedItemsInput.filter(input => input.action !== 'LINK_FIXED')
    ];
    for (const selectedInput of processingOrder) {
      const itemId = selectedInput.itemId;
      const item = selectedItems.find((entry) => entry.id === itemId);

      if (!item) {
        results.push({
          itemId,
          status: 'FAILED',
          message: 'Item selecionado nao foi localizado na fatura',
          createdTransactionIds: []
        });
        continue;
      }

      const action = selectedInput.action || 'IMPORT';

      const canImportSelectedAction = action === 'IMPORT_CREDIT'
        ? item.canImportAsCredit
        : item.canImport;
      if (!canImportSelectedAction || item.openFinance?.unavailable) {
        results.push({
          itemId,
          status: 'SKIPPED_NOT_IMPORTABLE',
          message: item.openFinance?.unavailable ? 'Compra indisponível. Atualize a fatura.' :
            item.nonImportableReason || 'Item nao pode ser importado',
          createdTransactionIds: []
        });
        continue;
      }

      const classification = classifyMatches(
        item,
        claimedOccurrences.size ? candidates.filter(candidate => candidate.matchSource !== 'PROJECTED_FIXED' ||
          !candidate.occurrenceKey || !claimedOccurrences.has(candidate.occurrenceKey)) : candidates,
        statement.referenceYear,
        statement.referenceMonth,
        fixedDescriptionAliases
      );

      if (action === 'IMPORT_CREDIT' && !selectedInput.creditKind) {
        results.push({
          itemId,
          status: 'FAILED',
          message: 'Natureza do credito deve ser informada',
          createdTransactionIds: []
        });
        continue;
      }

      if (action === 'LINK_FIXED') {
        if (item.direction !== 'DEBIT' || !isFixedAliasEligibleItem(item)) {
          results.push({
            itemId,
            status: 'FAILED',
            message: 'Somente despesas recorrentes simples podem ser vinculadas a fixas',
            createdTransactionIds: []
          });
          continue;
        }

        const explicit = selectedInput.fixedTemplateId !== undefined || selectedInput.occurrenceKey !== undefined;
        const projectedFixedMatches = classification.matchedTransactions.filter(
          candidate => candidate.matchSource === 'PROJECTED_FIXED' && candidate.fixedTemplateId &&
            isCandidateInStatementReference(candidate, statement.referenceYear, statement.referenceMonth)
        );
        let target = explicit
          ? selectedProjections.find(candidate =>
              candidate.fixedTemplateId === selectedInput.fixedTemplateId && candidate.occurrenceKey === selectedInput.occurrenceKey)
          : classification.matchedTransactions.length === 1 ? projectedFixedMatches[0] : undefined;
        const keepAmount = selectedInput.keepCashAmount !== undefined;
        const confirmOccurrence = selectedInput.applyStatementAmount || keepAmount;
        if (confirmOccurrence) {
          const { fixedTemplateId, occurrenceKey, fixedTransactionId } = selectedInput;
          const expectedKey = fixedTemplateId && buildOccurrenceKeyValue(fixedTemplateId, importedStatementInvoiceReference.closingDate);
          const matching = candidates.filter(candidate =>
            candidate.fixedTemplateId === fixedTemplateId &&
            isCandidateInStatementReference(candidate, statement.referenceYear, statement.referenceMonth) &&
            (candidate.occurrenceKey === expectedKey || (candidate.matchSource === 'TRANSACTION' && !candidate.occurrenceKey))
          );
          const candidate = matching.length === 1 ? matching[0] : undefined;
          target = expectedKey && expectedKey === occurrenceKey && candidate &&
            (!item.openFinance || !candidate.openFinanceCardMovementKey || candidate.openFinanceCardMovementKey === item.id) &&
            (fixedTransactionId === undefined || candidate.id === fixedTransactionId)
            ? { ...candidate, occurrenceKey: expectedKey } : undefined;
        }
        if (keepAmount && (selectedInput.applyStatementAmount || !selectedInput.fixedTransactionId ||
            target?.matchSource !== 'TRANSACTION' || !target.amount.equals(selectedInput.keepCashAmount!))) {
          results.push({
            itemId, status: 'FAILED', createdTransactionIds: [],
            message: 'O lançamento ou o valor da fixa mudou no Cash. Atualize a conciliação e confira o lançamento.'
          });
          continue;
        }
        const ownsPriorClaim = selectedInput.applyStatementAmount && target?.occurrenceKey &&
          claimedOccurrences.get(target.occurrenceKey) === itemId;
        if (!target?.fixedTemplateId || !target.occurrenceKey ||
          (claimedOccurrences.has(target.occurrenceKey) && !ownsPriorClaim)) {
          results.push({
            itemId,
            status: 'FAILED',
            message: explicit || target ? 'Ocorrência fixa indisponível para este vínculo na fatura.' : 'Nao foi possivel identificar uma fixa unica para vinculo',
            createdTransactionIds: []
          });
          continue;
        }
        const linkedFixed: NonNullable<ReconciliationCommitResult['results'][number]['linkedFixed']> = {
          fixedTemplateId: target.fixedTemplateId, occurrenceKey: target.occurrenceKey,
          matchKey: target.matchKey
        };
        claimedOccurrences.set(target.occurrenceKey, itemId);

        let createdTransactionIds: number[] = [];
        if (confirmOccurrence) {
          if (!params.existingTx) throw new Error('A confirmação financeira requer uma sessão de conciliação.');
          if (target.id !== null && await params.existingTx.creditCardReconciliationItemTransaction.findFirst({
            where: { transactionId: target.id }, select: { id: true }
          })) {
            throw new CreditCardReconciliationItemCommitError(itemId, 'Este lançamento já foi confirmado em outro item da conciliação.');
          }
          const occurrence = await FixedTransactionService.reconcileCardOccurrenceTx(params.existingTx, {
            templateId: target.fixedTemplateId,
            occurrenceKey: target.occurrenceKey,
            invoiceReference: importedStatementInvoiceReference,
            companyId: params.companyId,
            userId: params.userId,
            amount: item.amount,
            expectedTransactionId: selectedInput.fixedTransactionId,
            keepCashAmount: selectedInput.keepCashAmount
          });
          linkedFixed.transactionId = occurrence.transactionId;
          linkedFixed.matchKey = `transaction:${occurrence.transactionId}`;
          linkedFixed.amountChanged = occurrence.amountChanged;
          if (keepAmount) linkedFixed.keptCashAmount = target.amount.toFixed(2);
          if (occurrence.created) createdTransactionIds = [occurrence.transactionId];
          // The confirmed row is itself evidence for subsequent imports in this batch.
          const previousMatchKey = target.matchKey;
          candidates = candidates.filter(candidate => candidate.matchKey !== previousMatchKey);
          candidates.push({
            ...target, id: occurrence.transactionId, matchKey: linkedFixed.matchKey, matchSource: 'TRANSACTION',
            amount: keepAmount ? target.amount : parseDecimal(item.amount), requiresFixedAlias: false
          });
        }

        if (!explicit && classification.reason === 'MAPPED_FIXED') {
          const reassociated = forceLinkFixedItemIds.has(itemId);
          results.push({
            itemId,
            status: reassociated ? 'LINKED_FIXED' : 'SKIPPED_DUPLICATE',
            message: reassociated ? 'Item reassociado a fixa recorrente nesta conciliacao' : 'Descricao ja vinculada a fixa recorrente desta fatura',
            linkedFixed,
            createdTransactionIds: []
          });
          continue;
        }

        const normalizedSourceDescription = await saveFixedDescriptionAlias({
          accountId: params.accountId,
          companyId: params.companyId,
          userId: params.userId,
          sourceType: params.sourceType,
          fixedTemplateId: target.fixedTemplateId,
          sourceDescription: item.sourceDescription,
          existingTx: params.existingTx
        });
        fixedDescriptionAliases.set(normalizedSourceDescription, target.fixedTemplateId);

        results.push({
          itemId,
          status: 'LINKED_FIXED',
          message: keepAmount ? 'Fixa vinculada mantendo o valor do Cash.'
            : selectedInput.applyStatementAmount ? 'Ocorrência da fixa confirmada pelo valor do extrato.'
            : 'Descricao vinculada a fixa recorrente com sucesso',
          linkedFixed,
          createdTransactionIds
        });
        continue;
      }

      const description = selectedInput.description?.trim() || '';
      if (!description) {
        results.push({
          itemId,
          status: 'FAILED',
          message: 'Descricao do lancamento e obrigatoria',
          createdTransactionIds: []
        });
        continue;
      }

      if (action === 'IMPORT' && !selectedInput.categoryId) {
        results.push({
          itemId,
          status: 'FAILED',
          message: 'Categoria do lancamento deve ser informada',
          createdTransactionIds: []
        });
        continue;
      }

      if (
        (classification.status === 'OK' || classification.reason === 'AMBIGUOUS_EXACT') &&
        !forceImportItemIds.has(itemId)
      ) {
        const hasProjectedFixedMatch = classification.matchedTransactions.some(
          (candidate) => candidate.matchSource === 'PROJECTED_FIXED'
        );

        results.push({
          itemId,
          status: 'SKIPPED_DUPLICATE',
          message:
            classification.reason === 'MAPPED_FIXED'
              ? 'Descricao ja vinculada a fixa recorrente desta fatura'
              : hasProjectedFixedMatch
                ? 'Ja existe fixa equivalente prevista no cartao'
                : 'Ja existe lancamento equivalente no cartao',
          createdTransactionIds: []
        });
        continue;
      }

      try {
        if (action === 'IMPORT_CREDIT') {
          const transaction = await FinancialTransactionService.createCreditCardCredit({
            description,
            amount: item.amount,
            date: item.createDate,
            creditKind: selectedInput.creditKind!,
            refundOfTransactionId: selectedInput.refundOfTransactionId ?? null,
            categoryId: selectedInput.categoryId ?? null,
            notes: buildImportNote(params.sourceType, item),
            importSourceType: params.sourceType,
            importSourceDescription: item.sourceDescription,
            accountId: params.accountId,
            invoiceReference: importedStatementInvoiceReference,
            companyId: params.companyId,
            createdBy: params.userId
          }, params.existingTx, {
            deferPostCommitEffects: params.deferPostCommitEffects
          });

          candidates = [{
            matchKey: `transaction:${transaction.id}`,
            matchSource: 'TRANSACTION',
            id: transaction.id,
            fixedTemplateId: null,
            occurrenceKey: null,
            description: transaction.description,
            amount: new Prisma.Decimal(transaction.amount.toString()),
            direction: 'CREDIT',
            date: transaction.date,
            installmentNumber: transaction.installmentNumber,
            totalInstallments: transaction.totalInstallments,
            status: transaction.status,
            purchaseGroupId: transaction.purchaseGroupId,
            importSourceType: params.sourceType,
            openFinanceCardMovementKey: item.openFinance ? item.id : null,
            importSourceDescription: item.sourceDescription,
            creditCardInvoice: {
              id: transaction.creditCardInvoiceId ?? 0,
              referenceYear: statement.referenceYear,
              referenceMonth: statement.referenceMonth,
              status: CreditCardInvoiceStatus.OPEN,
              dueDate: importedStatementInvoiceReference.dueDate
            }
          }, ...candidates];

          results.push({
            itemId,
            status: 'CREATED',
            message: 'Credito lancado com sucesso',
            createdTransactionIds: [transaction.id]
          });
          continue;
        }

        const created = await FinancialTransactionService.createTransaction({
          description,
          amount: Number(item.amount),
          date: item.createDate,
          dueDate: item.createDate,
          effectiveDate: item.createDate,
          type: TransactionType.EXPENSE,
          status: TransactionStatus.COMPLETED,
          notes: buildImportNote(params.sourceType, item),
          importSourceType: params.sourceType,
          importSourceDescription: item.sourceDescription,
          fromAccountId: params.accountId,
          categoryId: selectedInput.categoryId,
          companyId: params.companyId,
          createdBy: params.userId,
          installmentCount: item.totalInstallments ?? 1,
          creditCardInvoiceReference: {
            ...importedStatementInvoiceReference,
            allowExternalSettlement: params.allowExternalSettlement,
            allowPaidInvoiceSettlement: params.allowPaidInvoiceSettlement
          },
          creditCardInvoiceAnchorInstallmentNumber: item.installmentNumber ?? 1
        }, params.existingTx, {
          deferPostCommitEffects: params.deferPostCommitEffects
        });
        const createdTransactions = normalizeCreatedTransactions(created);

        for (const transaction of createdTransactions) {
          candidates = [
            {
              matchKey: `transaction:${transaction.id}`,
              matchSource: 'TRANSACTION',
              id: transaction.id,
              fixedTemplateId: null,
              occurrenceKey: null,
              description: transaction.description,
              amount: new Prisma.Decimal(transaction.amount.toString()),
              direction: 'DEBIT',
              date: transaction.date,
              installmentNumber: transaction.installmentNumber,
              totalInstallments: transaction.totalInstallments,
              status: transaction.status,
              purchaseGroupId: transaction.purchaseGroupId,
              importSourceType: params.sourceType,
              openFinanceCardMovementKey: item.openFinance ? item.id : null,
              importSourceDescription: item.sourceDescription,
              creditCardInvoice: null
            },
            ...candidates
          ];
        }

        results.push({
          itemId,
          status: 'CREATED',
          message: 'Lancamento criado com sucesso',
          createdTransactionIds: createdTransactions.map((transaction) => transaction.id)
        });
      } catch (error: any) {
        if (params.existingTx) {
          const message = error?.message || 'Falha inesperada ao criar o lancamento';
          throw new CreditCardReconciliationItemCommitError(
            item.id,
            `Falha ao processar "${item.sourceDescription}": ${message}`
          );
        }
        results.push({
          itemId,
          status: 'FAILED',
          message: error.message || 'Erro ao criar lancamento',
          createdTransactionIds: []
        });
      }
    }

    return {
      statement: {
        sourceType: statement.sourceType,
        ...(statement.openFinance && { openFinance: statement.openFinance }),
        fileName: statement.fileName,
        dueDate: statement.dueDate.toISOString(),
        totalAmount: statement.totalAmount,
        parsedNetAmount: statement.parsedNetAmount,
        referenceYear: statement.referenceYear,
        referenceMonth: statement.referenceMonth
      },
      summary: {
        selectedCount: selectedItemIds.length,
        createdCount: results.filter(result => result.createdTransactionIds.length > 0).length,
        linkedFixedCount: results.filter((result) => result.status === 'LINKED_FIXED').length,
        skippedDuplicateCount: results.filter((result) => result.status === 'SKIPPED_DUPLICATE').length,
        skippedNotImportableCount: results.filter((result) => result.status === 'SKIPPED_NOT_IMPORTABLE').length,
        failedCount: results.filter((result) => result.status === 'FAILED').length
      },
      results: results.sort((a, b) => requestOrder.get(a.itemId)! - requestOrder.get(b.itemId)!)
    };
  }
}

export const __private__ = {
  parseOpenFinanceStatement,
  parseCaixaStatementText,
  parseCaixaOpenStatementText,
  parseBradescoStatementText,
  parseNubankStatementText,
  parseNubankOfxStatement,
  descriptionAliasSourceType,
  isCompatibleReconciliationSource,
  classifyMatches,
  buildPreviewItems,
  applyTargetReferenceToStatement,
  buildDateWindow,
  buildValueComparison
};
