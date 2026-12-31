import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Columns2,
  Download,
  FileSearch,
  RefreshCw,
  Rows3,
  Sparkles,
  Upload
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { CreditCardReconciliationRefresh } from '@/components/financial/CreditCardReconciliationRefresh';
import CategorySelect, { type CategoryOption } from '@/components/financial/CategorySelect';
import {
  CreditCardOpenFinanceSource,
  type OpenFinanceBill,
  type OpenFinanceBills
} from '@/components/financial/CreditCardOpenFinanceSource';
import {
  CreditCardCreditModal,
  type CreditCardCreditKind,
  type CreditCardCreditPayload
} from '@/components/financial/CreditCardCreditModal';
import { PageGuard } from '@/components/ui/AccessGuard';
import {
  AutocompleteInput,
  type AutocompleteSuggestion
} from '@/components/ui/AutoCompleteInput';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmationModal } from '@/components/ui/ConfirmationModal';
import { useToast } from '@/components/ui/ToastContext';
import { useConfirmation } from '@/hooks/useConfirmation';
import { useCreditCardOpenFinance } from '@/hooks/useCreditCardOpenFinance';
import api from '@/lib/api';
import { buildCreditCardReconciliationCsv } from '@/utils/creditCardCsv';
import {
  getAcceptedDifferenceLabel,
  getDisplayedItemStatus,
  getKeptCashAmount,
  readFileAsDataUrl,
  type ReconciliationItemProgress,
  type ReconciliationItemResolution,
  type ReconciliationItemStatus
} from '@/utils/creditCardReconciliation';
import {
  type CreditCardReconciliationSourceType,
  FinancialBank,
  getCreditCardReconciliationSourceType
} from '@/utils/banks';
import { downloadCsvFile } from '@/utils/csv';
import { getInvoiceDisplayStatus, getInvoiceDisplayStatusLabel } from '@/utils/creditCards';
import { formatCalendarDate, getCalendarDateValue } from '@/utils/financialStatus';

type StatementSourceType = CreditCardReconciliationSourceType | 'OPEN_FINANCE';
type ReconciliationReason =
  | 'EXACT'
  | 'MAPPED_FIXED'
  | 'AMBIGUOUS_EXACT'
  | 'INVOICE_DIVERGENCE'
  | 'AMOUNT_DIVERGENCE'
  | 'DATE_DIVERGENCE'
  | 'INSTALLMENT_DIVERGENCE'
  | 'NON_IMPORTABLE'
  | 'NO_MATCH';
type ReconciliationFilter = 'ALL' | ReconciliationItemStatus;
type ReconciliationSuggestionSource = 'RULE' | 'HISTORY' | 'AI';
type ReconciliationViewMode = 'DETAILED' | 'SIDE_BY_SIDE' | 'SUMMARY';
type ReconciliationMobilePanel = 'ZENIT' | 'FILE';

type ReconciliationValueComparisonStatus = 'MATCHED' | 'EXPLAINED' | 'UNEXPLAINED';

interface ReconciliationValueComparisonItem {
  itemId: string;
  description: string;
  amount: string;
}

interface ReconciliationValueComparisonMatch {
  itemId: string;
  sourceDescription: string;
  fileAmount: string;
  zenitAmount: string;
  differenceAmount: string;
  matchKey: string;
  transactionId: number | null;
  transactionDescription: string;
}

interface ReconciliationValueComparisonExtraItem {
  matchKey: string;
  transactionId: number | null;
  description: string;
  amount: string;
}

interface ReconciliationValueComparison {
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
}

interface ReconciliationValueAnalysisResponse {
  sessionId: number;
  revision: number;
  generatedAt: string;
  analysis: {
    headline: string;
    summary: string;
    findings: string[];
    model: string;
  };
}

interface CreditCardAccount {
  id: number;
  name: string;
  statementClosingDay?: number | null;
  statementDueDay?: number | null;
  bankName?: string | null;
  bankCode?: string | null;
  bank?: FinancialBank | null;
}

interface ReconciliationInvoiceListItem {
  id: number | null;
  referenceYear: number;
  referenceMonth: number;
  closingDate: string;
  dueDate: string;
  status: string;
  isProjected?: boolean;
  projectionKey?: string | null;
}

interface TargetInvoiceOption {
  key: string;
  invoiceId: number | null;
  projectionKey: string | null;
  referenceYear: number;
  referenceMonth: number;
  closingDate: string;
  dueDate: string;
  status: string;
  isProjected: boolean;
  source: 'CURRENT_RECOMMENDED' | 'PREVIOUS_RECOMMENDED' | 'INVOICE_HISTORY';
}

interface ReconciliationInvoiceSystemTransaction {
  id: number | null;
  description: string;
  amount: string;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  date?: string | null;
  dueDate?: string | null;
  isExternalCreditCardSettlement?: boolean;
  isProjected?: boolean;
  isFixedProjection?: boolean;
  fixedTemplateId?: number | null;
  recurringTransactionId?: number | null;
  type?: string;
  status?: string;
  archivedAt?: string | null;
  occurrenceKey?: string | null;
  category?: {
    id: number;
    name: string;
    color: string;
  } | null;
}

interface ReconciliationTargetInvoiceDetail {
  id: number | null;
  referenceYear: number;
  referenceMonth: number;
  dueDate: string;
  status: string;
  isProjected?: boolean;
  projectionKey?: string | null;
  transactions: ReconciliationInvoiceSystemTransaction[];
}

interface ReconciliationMatchedTransaction {
  matchKey: string;
  matchSource: 'TRANSACTION' | 'PROJECTED_FIXED';
  id: number | null;
  fixedTemplateId: number | null;
  occurrenceKey: string | null;
  description: string;
  amount: string;
  date: string;
  status: string;
  installmentNumber: number | null;
  totalInstallments: number | null;
  purchaseGroupId: string | null;
  invoiceReference: string | null;
  invoiceStatus: string | null;
}

interface ReconciliationPreviewItem {
  id: string;
  sequence: number;
  status: ReconciliationItemStatus;
  reason: ReconciliationReason;
  kind: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
  signedAmount: string;
  purchaseDate: string | null;
  datePrecision: 'PURCHASE_DATE' | 'STATEMENT_REFERENCE';
  installmentNumber: number | null;
  totalInstallments: number | null;
  sourceDescription: string;
  openFinance?: {
    category: string | null;
    merchant: string | null;
    descriptionRaw: string | null;
    unavailable?: boolean;
  };
  previousDecision?: {
    reference: string;
    label: string;
    canTransfer: boolean;
    token?: string;
    choices?: Array<{ token: string; label: string }>;
    allowDistinct?: boolean;
    reason?: string;
    blockImport?: boolean;
    blockConfirmation?: boolean;
    retryFixedTransactionId?: number;
  };
  sourceSection: string;
  cardSuffix: string | null;
  canImport: boolean;
  canImportAsCredit: boolean;
  nonImportableReason: string | null;
  historyOptions?: Array<{
    description: string;
    categoryId: number | null;
    categoryName: string | null;
    count: number;
    lastConfirmedAt?: string | null;
  }>;
  historySuggestedMatchKey?: string | null;
  matchHistoryReason?: string;
  suggestedDescription?: string | null;
  descriptionHistoryReason?: string;
  categorySuggestion: {
    categoryId: number | null;
    categoryName: string | null;
    categoryColor: string | null;
    categoryIcon: string | null;
    source: ReconciliationSuggestionSource | null;
    reason: string | null;
    descriptionFrequency?: number;
  };
  matchedTransactions: ReconciliationMatchedTransaction[];
  operationalMatchState?:
    | 'SUPPRESSED'
    | 'CLAIMED'
    | 'OUT_OF_SCOPE'
    | 'IDENTITY_CHANGED'
    | 'REVERSE_AMBIGUOUS'
    | 'UNCONFIRMED';
  progress?: ReconciliationItemProgress & {
    itemId: string;
    identityKey: string;
    terminal?: boolean;
    transactionIds?: number[];
    resolvedAt?: string | null;
    resolvedBy?: number | null;
  } | null;
}

interface ReconciliationPreview {
  statement: {
    sourceType: StatementSourceType;
    openFinance?: { billKey?: string; provisional?: boolean; unavailableCount?: number };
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
  valueComparison?: ReconciliationValueComparison;
  items: ReconciliationPreviewItem[];
}

interface ReconciliationCommitResult {
  statement: ReconciliationPreview['statement'];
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
  }>;
}

type ReconciliationSessionStatus = 'OPEN' | 'COMPLETED';

type ReconciliationItemDecision =
  | 'TRANSFER_PREVIOUS'
  | 'REVIEW_DISTINCT'
  | 'CONFIRM_EXISTING'
  | 'IGNORE'
  | 'RESTORE'
  | 'UNCONFIRM_EXISTING'
  | 'UNLINK_FIXED';

interface ReconciliationSession {
  id: number;
  accountId: number;
  referenceYear: number;
  referenceMonth: number;
  sourceType: StatementSourceType;
  fileName: string;
  fileHash: string;
  parserVersion?: number | null;
  status: ReconciliationSessionStatus;
  revision: number;
  createdBy: number;
  updatedBy?: number | null;
  completedAt?: string | null;
  completedBy?: number | null;
  createdAt: string;
  updatedAt: string;
}

interface ReconciliationProgress {
  totalCount: number;
  resolvedCount: number;
  pendingCount: number;
  importedCount: number;
  linkedFixedCount: number;
  confirmedExistingCount: number;
  ignoredCount: number;
}

interface ReconciliationWorkspace {
  session: ReconciliationSession | null;
  preview: ReconciliationPreview | null;
  progress: ReconciliationProgress | null;
  events: Array<{
    id: number;
    itemId?: string | null;
    userId?: number | null;
    action: string;
    details?: Record<string, unknown> | null;
    createdAt: string;
  }>;
  commitResult?: ReconciliationCommitResult | null;
}

type ReconciliationCommitAction = 'IMPORT' | 'IMPORT_CREDIT' | 'LINK_FIXED';

interface ReconciliationItemDraft {
  description: string;
  categoryId: string;
}

interface ReconciliationCommitSelection {
  itemId: string;
  action: ReconciliationCommitAction;
  description?: string;
  categoryId?: number;
  creditKind?: CreditCardCreditKind;
  refundOfTransactionId?: number;
  fixedTemplateId?: number;
  occurrenceKey?: string;
  fixedTransactionId?: number;
  applyStatementAmount?: true;
  keepCashAmount?: string;
}

const RECONCILIATION_SOURCE_CONFIG: Record<
  CreditCardReconciliationSourceType,
  {
    sourceLabel: string;
    selectLabel: string;
    helperText: string;
    accept: string;
    invalidFileMessage: string;
    analyzeFileMessage: string;
  }
> = {
  CAIXA_PDF: {
    sourceLabel: 'Arquivo Caixa',
    selectLabel: 'Selecionar arquivo da Caixa',
    helperText: 'Aceita o PDF da fatura fechada da Caixa ou um TXT copiado da fatura aberta.',
    accept: '.pdf,.txt',
    invalidFileMessage: 'Selecione um arquivo PDF ou TXT da fatura da Caixa',
    analyzeFileMessage: 'Selecione o arquivo da Caixa antes de analisar',
  },
  BRADESCO_CSV: {
    sourceLabel: 'CSV Bradesco',
    selectLabel: 'Selecionar CSV do Bradesco',
    helperText: 'Somente o layout atual de exportacao CSV do Bradesco e suportado neste momento.',
    accept: '.csv',
    invalidFileMessage: 'Selecione um arquivo CSV da fatura do Bradesco',
    analyzeFileMessage: 'Selecione o CSV da fatura do Bradesco antes de analisar',
  },
  NUBANK_CSV: {
    sourceLabel: 'CSV Nubank',
    selectLabel: 'Selecionar CSV ou OFX do Nubank',
    helperText: 'Importe a fatura do cartão em CSV ou OFX. Extratos da conta têm uma conciliação própria em Contas.',
    accept: '.csv,.ofx',
    invalidFileMessage: 'Selecione um arquivo CSV ou OFX da fatura do Nubank',
    analyzeFileMessage: 'Selecione o CSV ou OFX da fatura do Nubank antes de analisar',
  },
  NUBANK_OFX: {
    sourceLabel: 'OFX Nubank',
    selectLabel: 'Selecionar CSV ou OFX do Nubank',
    helperText: 'Importe a fatura do cartão em CSV ou OFX. Extratos da conta têm uma conciliação própria em Contas.',
    accept: '.csv,.ofx',
    invalidFileMessage: 'Selecione um arquivo CSV ou OFX da fatura do Nubank',
    analyzeFileMessage: 'Selecione o CSV ou OFX da fatura do Nubank antes de analisar',
  }
};

function formatCurrency(value: string | number) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(Number(value || 0));
}

function formatSignedCurrency(value: string | number) {
  const amount = Number(value || 0);
  if (amount > 0) {
    return `+${formatCurrency(amount)}`;
  }
  return formatCurrency(amount);
}

function getValueComparisonStatusLabel(status: ReconciliationValueComparisonStatus) {
  if (status === 'MATCHED') return 'Valores fecham';
  if (status === 'EXPLAINED') return 'Diferença explicada';
  return 'Diferença não explicada';
}

function getValueComparisonStatusClasses(status: ReconciliationValueComparisonStatus) {
  if (status === 'MATCHED') {
    return 'border-green-500/40 bg-tone-green-soft text-tone-green';
  }
  if (status === 'EXPLAINED') {
    return 'border-amber-500/40 bg-tone-amber-soft text-tone-amber';
  }
  return 'border-red-500/40 bg-tone-red-soft text-tone-red';
}

function getValueDifferenceLabel(comparison: ReconciliationValueComparison) {
  const difference = Number(comparison.differenceAmount || 0);
  if (difference === 0) return 'Sem diferença';
  return `Zenit ${formatCurrency(comparison.absoluteDifferenceAmount)} ${
    difference < 0 ? 'abaixo' : 'acima'
  }`;
}

function getIssuerComparison(preview: ReconciliationPreview | null) {
  if (preview?.statement.sourceType !== 'OPEN_FINANCE' ||
      preview.statement.openFinance?.provisional || !preview.valueComparison) return null;
  const { file, zenit } = preview.valueComparison;
  const cents = (value: string) => Math.round(Number(value) * 100);
  const issuer = cents(preview.statement.totalAmount);
  return {
    difference: Math.abs(cents(zenit.totalAmount) - issuer) / 100,
    differsFromRows: issuer !== cents(file.comparableAmount)
  };
}

function getStatusLabel(status: ReconciliationItemStatus) {
  if (status === 'OK') return 'OK';
  if (status === 'SIMILAR') return 'Similar';
  if (status === 'PENDING') return 'Pendente';
  return 'Nao importavel';
}

function getItemStatusLabel(item: ReconciliationPreviewItem) {
  if (isOpenFinanceExactMatch(item) && getItemResolution(item) === 'PENDING') {
    return 'A confirmar';
  }
  if (item.canImportAsCredit && getItemResolution(item) === 'PENDING') {
    return 'Crédito não lançado';
  }

  return getStatusLabel(getDisplayedItemStatus(item));
}

function getStatusClasses(status: ReconciliationItemStatus) {
  if (status === 'OK') {
    return 'border-green-500/40 bg-tone-green-soft text-tone-green';
  }

  if (status === 'SIMILAR') {
    return 'border-amber-500/40 bg-tone-amber-soft text-tone-amber';
  }

  if (status === 'PENDING') {
    return 'border-blue-500/40 bg-tone-blue-soft text-tone-blue';
  }

  return 'border-border-strong bg-elevated text-text-muted';
}

function getResolutionLabel(
  resolution: ReconciliationItemResolution,
  resolutionData?: Record<string, unknown> | null
) {
  switch (resolution) {
    case 'IMPORTED':
      return resolutionData?.action === 'IMPORT_CREDIT' ? 'Crédito lançado' : 'Importado';
    case 'LINKED_FIXED':
      return resolutionData?.mode === 'MATERIALIZED_FIXED' ? 'Fixa conciliada' : 'Fixa vinculada';
    case 'CONFIRMED_EXISTING':
      return resolutionData?.mode === 'AUTO_EXACT'
        ? 'Relacionado automaticamente'
        : 'Existente confirmado';
    case 'IGNORED':
      return 'Ignorado';
    default:
      return 'A conferir';
  }
}

function getCommitResultStatusLabel(
  status: ReconciliationCommitResult['results'][number]['status']
) {
  switch (status) {
    case 'CREATED':
      return 'Criado';
    case 'LINKED_FIXED':
      return 'Vinculado a fixa';
    case 'SKIPPED_DUPLICATE':
      return 'Duplicidade encontrada';
    case 'SKIPPED_NOT_IMPORTABLE':
      return 'Nao importavel';
    default:
      return 'Falhou';
  }
}

function isSuccessfulCommitStatus(
  status: ReconciliationCommitResult['results'][number]['status']
) {
  return status === 'CREATED' || status === 'LINKED_FIXED';
}

function isSuccessfulCommitResult(
  result: ReconciliationCommitResult['results'][number],
  resultPreview: ReconciliationPreview | null
) {
  if (isSuccessfulCommitStatus(result.status)) {
    return true;
  }

  return Boolean(
    result.status === 'SKIPPED_DUPLICATE' &&
      resultPreview?.items.some(
        (item) =>
          item.id === result.itemId &&
          getItemResolution(item) === 'LINKED_FIXED'
      )
  );
}

function shouldShowMatchReason(item: ReconciliationPreviewItem) {
  const resolution = getItemResolution(item);
  return resolution !== 'CONFIRMED_EXISTING' &&
    (resolution !== 'LINKED_FIXED' || item.reason === 'AMOUNT_DIVERGENCE' ||
      getKeptCashAmount(item) !== null);
}

function getReasonLabel(item: ReconciliationPreviewItem) {
  const acceptedDifference = getAcceptedDifferenceLabel(item);
  if (acceptedDifference) return acceptedDifference;
  if (
    item.operationalMatchState === 'SUPPRESSED' ||
    item.progress?.resolutionData?.mode === 'AUTO_MATCH_SUPPRESSED'
  ) {
    return 'Vínculo removido. Selecione a contraparte para confirmar novamente.';
  }

  switch (item.operationalMatchState) {
    case 'CLAIMED':
      return 'Este lançamento já foi usado em outro item da conciliação.';
    case 'OUT_OF_SCOPE':
      return 'A correspondência indicada não pertence ou não está disponível na fatura-alvo.';
    case 'IDENTITY_CHANGED':
      return 'Os dados do lançamento mudaram durante a análise. Revise a correspondência.';
    case 'REVERSE_AMBIGUOUS':
      return 'A mesma contraparte pode corresponder a mais de um item. Revise antes de confirmar.';
  }

  const hasProjectedFixedMatch = item.matchedTransactions.some(
    (transaction) => transaction.matchSource === 'PROJECTED_FIXED'
  );

  switch (item.reason) {
    case 'EXACT':
      if (isOpenFinanceExactMatch(item)) return 'Lançamento já encontrado. Confira e confirme a correspondência no Cash.';
      return hasProjectedFixedMatch
        ? 'Fixa projetada equivalente ja encontrada para esta fatura.'
        : 'Lancamento ja encontrado.';
    case 'MAPPED_FIXED':
      return 'O histórico desta descrição sugere a fixa desta fatura.';
    case 'AMBIGUOUS_EXACT':
      return hasProjectedFixedMatch
        ? 'Ha mais de uma correspondencia equivalente, incluindo fixas projetadas.'
        : 'Mais de um lancamento ja bate exatamente.';
    case 'INVOICE_DIVERGENCE':
      return 'Mesmo valor ou valor muito proximo, com mesma data/parcela, mas vinculado a outra fatura.';
    case 'AMOUNT_DIVERGENCE':
      if (item.matchedTransactions.some(transaction => transaction.fixedTemplateId)) {
        return 'O valor desta ocorrência da fixa difere do valor cobrado no extrato.';
      }
      return 'Mesma data, mesma parcela e mesma fatura, mas com pequena divergencia de valor.';
    case 'DATE_DIVERGENCE':
      return hasProjectedFixedMatch
        ? 'Existe fixa projetada com valor igual ou muito proximo nesta fatura; revise a data.'
        : 'Mesmo valor ou valor muito proximo, com divergencia de data.';
    case 'INSTALLMENT_DIVERGENCE':
      return 'Mesmo valor ou valor muito proximo, com divergencia de parcelamento.';
    case 'NON_IMPORTABLE':
      return 'Linha apenas informativa para esta rotina.';
    default:
      return 'Ainda nao ha lancamento equivalente no cartao.';
  }
}

function getMatchSummaryLabel(item: ReconciliationPreviewItem) {
  const matchCount = item.matchedTransactions.length;
  const isPending = getItemResolution(item) === 'PENDING';

  if (matchCount === 0) {
    return isPending ? 'Sem sugestão de correspondência' : 'Sem correspondência atual';
  }

  if (isPending) {
    return matchCount === 1
      ? '1 sugestão de correspondência'
      : `${matchCount} sugestões de correspondência`;
  }

  return matchCount === 1
    ? '1 correspondência encontrada'
    : `${matchCount} correspondências encontradas`;
}

function getSectionLabel(section: string) {
  switch (section) {
    case 'PURCHASES':
      return 'Compras';
    case 'INSTALLMENTS':
      return 'Compras parceladas';
    case 'ANNUITY':
      return 'Anuidade';
    case 'OTHER':
      return 'Outros';
    default:
      return 'Demonstrativo';
  }
}

function getSuggestionSourceLabel(source: ReconciliationSuggestionSource | null) {
  if (source === 'RULE') return 'Regra';
  if (source === 'HISTORY') return 'Historico';
  if (source === 'AI') return 'IA';
  return null;
}

function formatInstallmentLabel(
  installmentNumber: number | null,
  totalInstallments: number | null
) {
  if (!installmentNumber || !totalInstallments) {
    return '-';
  }

  return `${installmentNumber}/${totalInstallments}`;
}

function formatReference(referenceMonth: number, referenceYear: number) {
  return `${String(referenceMonth).padStart(2, '0')}/${referenceYear}`;
}

function buildInvoiceReferenceKey(referenceYear: number, referenceMonth: number) {
  return `${referenceYear}-${String(referenceMonth).padStart(2, '0')}`;
}

function buildDateWithClampedDay(year: number, monthIndex: number, day: number) {
  const safeDay = Math.max(1, Math.min(day, 31));
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  return new Date(year, monthIndex, Math.min(safeDay, lastDay), 12, 0, 0, 0);
}

function buildInvoiceReferenceForMonth(
  referenceYear: number,
  referenceMonth: number,
  closingDay: number,
  dueDay: number
) {
  const closingDate = buildDateWithClampedDay(referenceYear, referenceMonth - 1, closingDay);
  const dueMonthOffset = dueDay > closingDay ? 0 : 1;
  const dueBase = new Date(referenceYear, referenceMonth - 1 + dueMonthOffset, 1, 12, 0, 0, 0);
  const dueDate = buildDateWithClampedDay(dueBase.getFullYear(), dueBase.getMonth(), dueDay);

  return {
    referenceYear,
    referenceMonth,
    closingDate: closingDate.toISOString(),
    dueDate: dueDate.toISOString()
  };
}

function resolveCurrentOpenInvoiceReference(
  closingDay: number,
  dueDay: number,
  now: Date = new Date()
) {
  const referenceBase = new Date(
    now.getFullYear(),
    now.getMonth() + (now.getDate() <= closingDay ? 0 : 1),
    1,
    12,
    0,
    0,
    0
  );

  return buildInvoiceReferenceForMonth(
    referenceBase.getFullYear(),
    referenceBase.getMonth() + 1,
    closingDay,
    dueDay
  );
}

function shiftInvoiceReferenceMonth(
  referenceYear: number,
  referenceMonth: number,
  monthOffset: number,
  closingDay: number,
  dueDay: number
) {
  const referenceBase = new Date(referenceYear, referenceMonth - 1 + monthOffset, 1, 12, 0, 0, 0);

  return buildInvoiceReferenceForMonth(
    referenceBase.getFullYear(),
    referenceBase.getMonth() + 1,
    closingDay,
    dueDay
  );
}

function referenceForBill(card: CreditCardAccount | null, bill: OpenFinanceBill) {
  if (!card?.statementClosingDay || !card.statementDueDay) return null;
  const [year, month] = bill.dueDate.split('-').map(Number);
  // An early due day belongs to the month after the closing date.
  return shiftInvoiceReferenceMonth(
    year, month, card.statementDueDay <= card.statementClosingDay ? -1 : 0,
    card.statementClosingDay, card.statementDueDay
  );
}

function matchesBankBill(card: CreditCardAccount | null, option: TargetInvoiceOption, bill: OpenFinanceBill) {
  const reference = referenceForBill(card, bill);
  return reference
    ? option.referenceYear === reference.referenceYear && option.referenceMonth === reference.referenceMonth
    : getCalendarDateValue(option.dueDate)?.slice(0, 7) === bill.dueDate.slice(0, 7);
}

function buildTargetInvoiceOptions(
  card: CreditCardAccount | null,
  invoices: ReconciliationInvoiceListItem[],
  bills: OpenFinanceBill[] = []
): TargetInvoiceOption[] {
  const optionsByKey = new Map<string, TargetInvoiceOption>();
  const existingInvoicesByKey = new Map(
    invoices.map((invoice) => [
      buildInvoiceReferenceKey(invoice.referenceYear, invoice.referenceMonth),
      invoice
    ])
  );

  const addOption = (option: TargetInvoiceOption) => {
    if (option.status === 'PAID') {
      return;
    }

    if (!optionsByKey.has(option.key)) {
      optionsByKey.set(option.key, {
        ...option,
        status: getInvoiceDisplayStatus(option.status, option.dueDate)
      });
    }
  };

  if (card?.statementClosingDay && card?.statementDueDay) {
    const currentOpenReference = resolveCurrentOpenInvoiceReference(
      card.statementClosingDay,
      card.statementDueDay
    );
    const currentOpenKey = buildInvoiceReferenceKey(
      currentOpenReference.referenceYear,
      currentOpenReference.referenceMonth
    );
    const currentOpenInvoice = existingInvoicesByKey.get(currentOpenKey);

    addOption({
      key: currentOpenKey,
      invoiceId: currentOpenInvoice?.id ?? null,
      projectionKey: currentOpenInvoice?.projectionKey ?? null,
      referenceYear: currentOpenReference.referenceYear,
      referenceMonth: currentOpenReference.referenceMonth,
      closingDate: currentOpenInvoice?.closingDate || currentOpenReference.closingDate,
      dueDate: currentOpenInvoice?.dueDate || currentOpenReference.dueDate,
      status: currentOpenInvoice?.status || 'OPEN',
      isProjected: Boolean(currentOpenInvoice?.isProjected),
      source: 'CURRENT_RECOMMENDED'
    });

    const previousReference = shiftInvoiceReferenceMonth(
      currentOpenReference.referenceYear,
      currentOpenReference.referenceMonth,
      -1,
      card.statementClosingDay,
      card.statementDueDay
    );
    const previousKey = buildInvoiceReferenceKey(
      previousReference.referenceYear,
      previousReference.referenceMonth
    );
    const previousInvoice = existingInvoicesByKey.get(previousKey);

    addOption({
      key: previousKey,
      invoiceId: previousInvoice?.id ?? null,
      projectionKey: previousInvoice?.projectionKey ?? null,
      referenceYear: previousReference.referenceYear,
      referenceMonth: previousReference.referenceMonth,
      closingDate: previousInvoice?.closingDate || previousReference.closingDate,
      dueDate: previousInvoice?.dueDate || previousReference.dueDate,
      status: previousInvoice?.status || 'CLOSED',
      isProjected: Boolean(previousInvoice?.isProjected),
      source: 'PREVIOUS_RECOMMENDED'
    });

    for (const bill of bills) {
      const reference = referenceForBill(card, bill);
      if (!reference) continue;
      const key = buildInvoiceReferenceKey(reference.referenceYear, reference.referenceMonth);
      if (existingInvoicesByKey.has(key)) continue;
      addOption({
        ...reference, key, invoiceId: null, projectionKey: null,
        status: 'CLOSED', isProjected: true, source: 'INVOICE_HISTORY'
      });
    }
  }

  invoices.forEach((invoice) => {
    const key = buildInvoiceReferenceKey(invoice.referenceYear, invoice.referenceMonth);

    addOption({
      key,
      invoiceId: invoice.id,
      projectionKey: invoice.projectionKey ?? null,
      referenceYear: invoice.referenceYear,
      referenceMonth: invoice.referenceMonth,
      closingDate: invoice.closingDate,
      dueDate: invoice.dueDate,
      status: invoice.status,
      isProjected: Boolean(invoice.isProjected),
      source: 'INVOICE_HISTORY'
    });
  });

  const sourceOrder: Record<TargetInvoiceOption['source'], number> = {
    CURRENT_RECOMMENDED: 0,
    PREVIOUS_RECOMMENDED: 1,
    INVOICE_HISTORY: 2
  };

  return Array.from(optionsByKey.values()).sort((left: TargetInvoiceOption, right: TargetInvoiceOption) => {
    if (sourceOrder[left.source] !== sourceOrder[right.source]) {
      return sourceOrder[left.source] - sourceOrder[right.source];
    }

    if (left.referenceYear !== right.referenceYear) {
      return right.referenceYear - left.referenceYear;
    }

    if (left.referenceMonth !== right.referenceMonth) {
      return right.referenceMonth - left.referenceMonth;
    }

    return new Date(right.dueDate).getTime() - new Date(left.dueDate).getTime();
  });
}

function getTargetInvoiceOptionLabel(option: TargetInvoiceOption) {
  const prefix =
    option.source === 'CURRENT_RECOMMENDED'
      ? 'Atual recomendada'
      : option.source === 'PREVIOUS_RECOMMENDED'
        ? 'Ultima fechada'
        : 'Outra referencia';
  const statusLabel = getInvoiceDisplayStatusLabel(option.status);
  const projectionLabel = option.isProjected ? 'projetada' : 'real';

  return `${prefix} • ${formatReference(option.referenceMonth, option.referenceYear)} • ${statusLabel} • vence ${formatCalendarDate(option.dueDate)} • ${projectionLabel}`;
}

function isOpenFinanceExactMatch(item: ReconciliationPreviewItem) {
  return Boolean(item.openFinance && item.reason === 'EXACT' && item.matchedTransactions.length);
}

function isConfirmationBlocked(item: ReconciliationPreviewItem) {
  return Boolean(item.openFinance?.unavailable || item.previousDecision?.blockConfirmation);
}

function isImportBlocked(item: ReconciliationPreviewItem, fixedId?: number | null) {
  if (item.openFinance?.unavailable) return true;
  if (fixedId != null && fixedId === item.previousDecision?.retryFixedTransactionId) return false;
  return Boolean(item.previousDecision?.blockImport);
}

function isManuallyImportable(item: ReconciliationPreviewItem) {
  return (
    item.canImport &&
    !isImportBlocked(item) &&
    !isOpenFinanceExactMatch(item) &&
    item.status !== 'OK' &&
    (!item.progress || item.progress.resolution === 'PENDING')
  );
}

function getItemResolution(item: ReconciliationPreviewItem): ReconciliationItemResolution {
  if (item.progress?.resolution) {
    return item.progress.resolution;
  }

  // Match classification is only a suggestion. Resolution advances exclusively
  // when the persisted workspace contains an explicit human checkpoint.
  return 'PENDING';
}

function canIgnoreItem(item: ReconciliationPreviewItem) {
  return (
    !item.openFinance?.unavailable &&
    item.status !== 'NOT_IMPORTABLE' &&
    (item.canImport || item.canImportAsCredit) &&
    getItemResolution(item) === 'PENDING'
  );
}

function buildProgressFromPreview(preview: ReconciliationPreview | null): ReconciliationProgress | null {
  if (!preview) {
    return null;
  }

  const resolutions = preview.items.map(getItemResolution);
  const count = (resolution: ReconciliationItemResolution) =>
    resolutions.filter((value) => value === resolution).length;
  const resolvedCount = preview.items.filter(
    (item) =>
      item.progress?.terminal ||
      (item.status === 'NOT_IMPORTABLE' && !item.canImportAsCredit) ||
      getItemResolution(item) !== 'PENDING'
  ).length;
  const pendingCount = resolutions.length - resolvedCount;

  return {
    totalCount: resolutions.length,
    resolvedCount,
    pendingCount,
    importedCount: count('IMPORTED'),
    linkedFixedCount: count('LINKED_FIXED'),
    confirmedExistingCount: count('CONFIRMED_EXISTING'),
    ignoredCount: count('IGNORED')
  };
}

function getProjectedFixedMatches(item: ReconciliationPreviewItem) {
  return item.matchedTransactions.filter(
    (transaction) => transaction.matchSource === 'PROJECTED_FIXED'
  );
}

function historicalMatchTitle(item: ReconciliationPreviewItem) {
  return item.matchHistoryReason ? 'Sugerido pelo histórico' : 'Sugerido por faturas anteriores';
}

function HistoricalMatchLabel({ item }: { item: ReconciliationPreviewItem }) {
  if (item.matchHistoryReason) {
    return <span className="mt-1 block break-words text-xs font-medium text-accent">{item.matchHistoryReason}</span>;
  }
  return (
    <span className="rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent">
      {historicalMatchTitle(item)}
    </span>
  );
}

function CardBankMetadata({ item }: { item: ReconciliationPreviewItem }) {
  if (!item.openFinance) return null;
  const { category, merchant, descriptionRaw } = item.openFinance;
  return (
    <span className="mt-1 block break-words text-xs text-text-muted">
      {item.openFinance.unavailable && (
        <span className="block text-tone-amber">O banco deixou de listar esta compra. Aguarde a fatura definitiva para conferi-la.</span>
      )}
      {item.previousDecision && getItemResolution(item) === 'PENDING' && (
        <span className="block text-tone-amber">
          {item.previousDecision.label} em {item.previousDecision.reference}.{' '}
          {item.previousDecision.reason || (item.previousDecision.blockImport && 'Importação bloqueada para evitar duplicidade.')}
        </span>
      )}
      {descriptionRaw && descriptionRaw !== item.sourceDescription && (
        <span className="block">Original do banco · {descriptionRaw}</span>
      )}
      {merchant && merchant !== item.sourceDescription && <span className="block">{merchant}</span>}
      {category && <span className="block">Categoria do banco · {category}</span>}
      {item.totalInstallments && item.totalInstallments > 1 && isManuallyImportable(item) && (
        <span className="block">A importação cria apenas a parcela desta fatura.</span>
      )}
    </span>
  );
}

function TransferPreviousDecision({
  previous, disabled, onTransfer, onDistinct
}: {
  previous: NonNullable<ReconciliationPreviewItem['previousDecision']>;
  disabled: boolean;
  onTransfer: (token: string) => void;
  onDistinct: (token: string) => void;
}) {
  const [choice, setChoice] = useState('');
  const token = previous.choices?.length
    ? previous.choices.find(option => option.token === choice)?.token
    : previous.token;
  return (
    <div className="flex min-w-0 max-w-xs flex-col gap-1.5">
      {previous.canTransfer && Boolean(previous.choices?.length) && (
        <label className="text-xs font-medium text-text-muted">
          Lançamento da provisória
          <select value={choice} disabled={disabled} onChange={event => setChoice(event.target.value)}
            className="mt-1 block w-full min-w-0 rounded border border-border bg-background px-2 py-2 text-sm text-text">
            <option value="">Selecione o lançamento</option>
            {previous.choices?.map(option => (
              <option key={option.token} value={option.token}>{option.label}</option>
            ))}
          </select>
        </label>
      )}
      {previous.canTransfer && (
        <Button variant="outline" disabled={disabled || !token} onClick={() => token && onTransfer(token)}>
          Transferir decisão de {previous.reference}
        </Button>
      )}
      {previous.allowDistinct && previous.token && (
        <>
          <Button variant="outline" disabled={disabled} onClick={() => previous.token && onDistinct(previous.token)}>
            É outra compra
          </Button>
          <span className="break-words text-xs text-text-muted">
            Se for outra compra, você poderá importá-la separadamente.
          </span>
        </>
      )}
    </div>
  );
}

function isPurchaseForFixedLink(item: ReconciliationPreviewItem) {
  return item.canImport && item.direction === 'DEBIT' && item.kind === 'PURCHASE' &&
    !item.installmentNumber && !item.totalInstallments;
}

function isFixedProjectionRow(transaction: ReconciliationInvoiceSystemTransaction) {
  return transaction.id == null && (transaction.isFixedProjection || (transaction.isProjected && transaction.fixedTemplateId != null));
}

function isFixedInvoiceRow(transaction: ReconciliationInvoiceSystemTransaction) {
  return isFixedProjectionRow(transaction) || (transaction.id != null &&
    Boolean(transaction.recurringTransactionId || transaction.fixedTemplateId) &&
    (!transaction.type || transaction.type === 'EXPENSE'));
}

function usesFixedLink(item: ReconciliationPreviewItem, transaction: ReconciliationInvoiceSystemTransaction) {
  return isFixedProjectionRow(transaction) || (isPurchaseForFixedLink(item) && isFixedInvoiceRow(transaction));
}

function fixedOccurrenceTarget(transaction: ReconciliationInvoiceSystemTransaction, reference: string) {
  if (!isFixedInvoiceRow(transaction) || transaction.archivedAt || transaction.status === 'CANCELED' ||
      transaction.isExternalCreditCardSettlement || (transaction.installmentNumber ?? 1) !== 1 ||
      (transaction.totalInstallments ?? 1) !== 1) return null;
  const fixedTemplateId = transaction.recurringTransactionId ?? transaction.fixedTemplateId;
  if (!fixedTemplateId || !Number.isSafeInteger(fixedTemplateId) || fixedTemplateId <= 0) return null;
  const occurrenceKey = `${fixedTemplateId}:${reference}`;
  if (transaction.occurrenceKey !== occurrenceKey && (transaction.id == null || transaction.occurrenceKey != null)) {
    return null;
  }
  return transaction.id == null ? { fixedTemplateId, occurrenceKey }
    : { fixedTemplateId, occurrenceKey, fixedTransactionId: transaction.id };
}

function getFixedProjectionTarget(transaction?: ReconciliationInvoiceSystemTransaction | null) {
  if (!transaction || !isFixedProjectionRow(transaction)) return null;
  const { fixedTemplateId, occurrenceKey } = transaction;
  if (!fixedTemplateId || !Number.isSafeInteger(fixedTemplateId) || fixedTemplateId <= 0 ||
      !occurrenceKey || !occurrenceKey.startsWith(fixedTemplateId + ':')) return null;
  return { fixedTemplateId, occurrenceKey };
}

function getLinkedFixedKey(item: ReconciliationPreviewItem) {
  if (getItemResolution(item) !== 'LINKED_FIXED') return null;
  const data = item.progress?.resolutionData;
  if (data?.mode === 'MATERIALIZED_FIXED' && typeof data.transactionId === 'number') {
    return `transaction:${data.transactionId}`;
  }
  if (typeof data?.matchKey === 'string' && data.matchKey.startsWith('projected-fixed:')) return data.matchKey;
  if (typeof data?.fixedTemplateId === 'number' && typeof data.occurrenceKey === 'string') {
    return `projected-fixed:${data.fixedTemplateId}:${data.occurrenceKey}`;
  }
  const matches = getProjectedFixedMatches(item);
  return matches.length === 1 ? getMatchedTransactionSystemKey(matches[0]) : null;
}

function getSystemInvoiceTransactionKey(transaction: ReconciliationInvoiceSystemTransaction) {
  if (transaction.id != null) {
    return `transaction:${transaction.id}`;
  }

  const target = getFixedProjectionTarget(transaction);
  if (target) {
    return `projected-fixed:${target.fixedTemplateId}:${target.occurrenceKey}`;
  }

  return `projection:${transaction.description}:${transaction.amount}:${
    transaction.dueDate || transaction.date || ''
  }:${transaction.installmentNumber || ''}:${transaction.totalInstallments || ''}`;
}

function getMatchedTransactionSystemKey(transaction: ReconciliationMatchedTransaction) {
  if (transaction.matchSource === 'TRANSACTION' && transaction.id !== null) {
    return `transaction:${transaction.id}`;
  }

  if (
    transaction.matchSource === 'PROJECTED_FIXED' &&
    transaction.fixedTemplateId !== null &&
    transaction.occurrenceKey
  ) {
    return `projected-fixed:${transaction.fixedTemplateId}:${transaction.occurrenceKey}`;
  }

  return null;
}

function getSystemInvoiceTransactionAliases(
  transaction: ReconciliationInvoiceSystemTransaction
) {
  const aliases: string[] = [];

  if (transaction.id != null) {
    aliases.push(`transaction:${transaction.id}`);
  }

  if (transaction.occurrenceKey) {
    aliases.push(`occurrence:${transaction.occurrenceKey}`);
  }

  if (getFixedProjectionTarget(transaction)) {
    aliases.push(getSystemInvoiceTransactionKey(transaction));
  }

  return Array.from(new Set(aliases));
}

function getMatchedTransactionSystemAliases(transaction: ReconciliationMatchedTransaction) {
  const aliases: string[] = [];
  const transactionKey = getMatchedTransactionSystemKey(transaction);

  if (transactionKey) {
    aliases.push(transactionKey);
  }

  if (transaction.occurrenceKey) {
    aliases.push(`occurrence:${transaction.occurrenceKey}`);
  }

  return Array.from(new Set(aliases));
}

interface PreviewItemSystemMatchResolution {
  rowIds: Set<string>;
  outsideTargetCount: number;
  unresolvedCount: number;
  hasIdentityCollision: boolean;
}

function resolvePreviewItemSystemMatches(params: {
  item: ReconciliationPreviewItem;
  localSelectionKey?: string;
  rowIdsByIdentityKey: Map<string, Set<string>>;
  targetInvoiceReference?: string | null;
}): PreviewItemSystemMatchResolution {
  const rowIds = new Set<string>();
  let outsideTargetCount = 0;
  let unresolvedCount = 0;
  let hasIdentityCollision = false;

  const addResolvedRows = (resolvedRowIds: Set<string> | undefined) => {
    if (!resolvedRowIds || resolvedRowIds.size === 0) {
      return false;
    }

    if (resolvedRowIds.size > 1) {
      hasIdentityCollision = true;
    }

    resolvedRowIds.forEach((rowId) => rowIds.add(rowId));
    return true;
  };

  if (params.localSelectionKey) {
    if (!addResolvedRows(params.rowIdsByIdentityKey.get(params.localSelectionKey))) {
      unresolvedCount = 1;
    }

    return {
      rowIds,
      outsideTargetCount,
      unresolvedCount,
      hasIdentityCollision
    };
  }

  params.item.matchedTransactions.forEach((transaction) => {
    const primaryKey = getMatchedTransactionSystemKey(transaction);
    if (primaryKey && addResolvedRows(params.rowIdsByIdentityKey.get(primaryKey))) {
      return;
    }

    const occurrenceKey = transaction.occurrenceKey
      ? `occurrence:${transaction.occurrenceKey}`
      : null;
    if (occurrenceKey && addResolvedRows(params.rowIdsByIdentityKey.get(occurrenceKey))) {
      return;
    }

    if (
      params.targetInvoiceReference &&
      transaction.invoiceReference &&
      transaction.invoiceReference !== params.targetInvoiceReference
    ) {
      outsideTargetCount += 1;
      return;
    }

    unresolvedCount += 1;
  });

  return {
    rowIds,
    outsideTargetCount,
    unresolvedCount,
    hasIdentityCollision
  };
}

function getSystemTransactionDateLabel(transaction: ReconciliationInvoiceSystemTransaction) {
  if (transaction.date) {
    return `Compra em ${formatCalendarDate(transaction.date)}`;
  }

  if (transaction.dueDate) {
    return `Vence em ${formatCalendarDate(transaction.dueDate)}`;
  }

  return 'Sem data informada';
}

function initialItemDraft(item: ReconciliationPreviewItem): ReconciliationItemDraft {
  const option = item.historyOptions?.[0];
  const categoryId = option && !item.categorySuggestion.descriptionFrequency && !item.descriptionHistoryReason
    ? option.categoryId
    : item.categorySuggestion.categoryId;
  return {
    description: item.suggestedDescription ?? option?.description ?? item.sourceDescription,
    categoryId: String(categoryId ?? '')
  };
}

function descriptionHint(item: ReconciliationPreviewItem, description: string) {
  if (!item.suggestedDescription) return null;
  if (item.descriptionHistoryReason) {
    if (description !== item.suggestedDescription) return `Sugestão do histórico · ${item.suggestedDescription}`;
    return item.descriptionHistoryReason === item.matchHistoryReason ? null : item.descriptionHistoryReason;
  }
  return description === item.suggestedDescription
    ? 'Descrição sugerida pela última conciliação.'
    : 'Descrição da última conciliação: ' + item.suggestedDescription;
}

interface ExpenseDraftEditorProps {
  item: ReconciliationPreviewItem;
  draft: ReconciliationItemDraft;
  categoryName?: string;
  categories: CategoryOption[];
  categoriesLoading: boolean;
  compact: boolean;
  disabled: boolean;
  importing: boolean;
  onEdit: (changes: Partial<ReconciliationItemDraft>) => void;
  onSelectDescription: (suggestion: AutocompleteSuggestion) => void;
  fetchDescriptions: (query: string) => Promise<AutocompleteSuggestion[]>;
  onImport: () => void;
}

function ExpenseDraftEditor({
  item, draft, categoryName, categories, categoriesLoading, compact, disabled, importing,
  onEdit, onSelectDescription, fetchDescriptions, onImport
}: ExpenseDraftEditorProps) {
  const [expanded, setExpanded] = useState(false);
  const fieldId = React.useId();
  const options = item.historyOptions ?? [];
  const commonDescription = options.length > 1 && options.every((option) =>
    option.description.localeCompare(options[0].description, 'pt-BR', { sensitivity: 'base' }) === 0
  ) ? options[0].description : null;
  const { categorySuggestion } = item;
  const hint = descriptionHint(item, draft.description);
  const byFrequency = Boolean(categorySuggestion.descriptionFrequency);
  const sourceLabel = getSuggestionSourceLabel(categorySuggestion.source);
  const showReason = byFrequency
    ? draft.description === initialItemDraft(item).description && draft.categoryId === String(categorySuggestion.categoryId)
    : !options.length;
  return (
    <div className="mt-4 min-w-0 border-t border-border pt-3">
      {compact && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="text-xs font-medium text-text-muted">Nova despesa no Zenit</span>
            <p id={fieldId + '-summary'} className="break-words text-sm text-text">
              {draft.description || 'Informe a descrição'} · {categoryName || 'Selecione a categoria'}
            </p>
          </div>
          <Button type="button" variant="outline" aria-expanded={expanded} aria-controls={fieldId}
            aria-describedby={fieldId + '-summary'} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Recolher edição' : 'Revisar lançamento'}
          </Button>
        </div>
      )}
      <div id={fieldId} hidden={compact && !expanded}>
        {(!compact || expanded) && (<>
          {hint && <p className="mt-2 break-words text-sm text-text-muted">{hint}</p>}
          {options.length > 0 && (
            <fieldset className="my-3 min-w-0">
              <legend className="mb-2 text-sm font-medium text-text">
                {commonDescription
                  ? `Categorias usadas para “${commonDescription}” em faturas anteriores deste cartão`
                  : 'Escolhas em faturas anteriores deste cartão'}
              </legend>
              <div className="flex flex-wrap gap-2">
                {options.map((option, index) => {
                  const categoryId = String(option.categoryId ?? '');
                  const selected = draft.categoryId === categoryId && (commonDescription !== null || draft.description === option.description);
                  return (
                    <Button
                      key={JSON.stringify([option.description, option.categoryId])}
                      type="button"
                      variant="outline"
                      aria-pressed={selected}
                      disabled={disabled}
                      className={`max-w-full break-words text-left ${selected ? 'border-accent bg-accent/10' : ''}`}
                      onClick={() => onEdit(commonDescription ? { categoryId } : { description: option.description, categoryId })}
                    >
                      <span className="min-w-0">
                        <span className="block">
                          {!commonDescription && `${option.description} · `}{option.categoryName || 'Sem categoria'}
                        </span>
                        <span className="block text-xs text-text-muted">
                          {index === 0 && (option.lastConfirmedAt ? 'Última escolha · ' : !byFrequency && 'Sugestão inicial · ')}
                          {option.count} {option.count === 1 ? 'uso' : 'usos'}
                        </span>
                      </span>
                    </Button>
                  );
                })}
              </div>
            </fieldset>
          )}
          <div className={`mt-3 grid min-w-0 gap-3 ${compact ? '' : 'lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]'}`}>
            <div>
              <AutocompleteInput
                id={fieldId + '-description'}
                label="Descrição a lançar"
                value={draft.description}
                onChange={(description) => onEdit({ description })}
                onSuggestionSelect={onSelectDescription}
                fetchSuggestions={fetchDescriptions}
                placeholder="Digite para buscar descrições anteriores"
                minLength={3}
                maxSuggestions={10}
                disabled={disabled}
              />
              {!draft.description.trim() && <p className="mt-2 text-sm text-tone-amber">Informe a descrição do lançamento.</p>}
            </div>
            <div>
              <CategorySelect
                id={fieldId + '-category'}
                label="Categoria a lançar"
                categories={categories}
                value={draft.categoryId}
                onChange={(categoryId) => onEdit({ categoryId })}
                placeholder={categoriesLoading ? 'Carregando categorias...' : 'Selecione a categoria'}
                disabled={disabled || categoriesLoading}
              />
              {!byFrequency && !options.length && sourceLabel && (
                <p className="mt-2 text-sm text-text-muted">Sugestão inicial por {sourceLabel.toLowerCase()}.</p>
              )}
              {showReason && categorySuggestion.reason && (
                <p className="mt-1 text-sm text-text-subtle">{categorySuggestion.reason}</p>
              )}
              {!draft.categoryId && <p className="mt-2 text-sm text-tone-amber">Escolha a categoria antes de importar este item.</p>}
            </div>
          </div>
          <Button type="button" variant="outline" className="mt-3" onClick={onImport}
            disabled={disabled || categoriesLoading || !draft.description.trim() || !draft.categoryId}>
            {importing ? 'Importando...' : 'Importar este item'}
          </Button>
        </>)}
      </div>
    </div>
  );
}

function hasAnyFileExtension(fileName: string, extensions: string[]) {
  const normalizedFileName = fileName.toLowerCase();

  return extensions.some((extension) => normalizedFileName.endsWith(extension));
}

function isPdfOrTxtStatementFile(file: File) {
  const fileType = file.type.toLowerCase();

  return (
    hasAnyFileExtension(file.name, ['.pdf', '.txt']) ||
    fileType === 'application/pdf' ||
    fileType === 'text/plain' ||
    fileType === 'application/octet-stream'
  );
}

function isCsvStatementFile(file: File) {
  const fileType = file.type.toLowerCase();

  return (
    hasAnyFileExtension(file.name, ['.csv']) ||
    fileType === 'text/csv' ||
    fileType === 'application/csv' ||
    fileType === 'application/vnd.ms-excel' ||
    fileType === 'application/octet-stream'
  );
}

function isOfxStatementFile(file: File) {
  const fileType = file.type.toLowerCase();

  return (
    hasAnyFileExtension(file.name, ['.ofx']) ||
    fileType === 'application/x-ofx' ||
    fileType === 'application/ofx' ||
    fileType === 'text/ofx'
  );
}

interface SystemInvoiceTransactionRow {
  rowId: string;
  transactionKey: string;
  aliases: string[];
  transaction: ReconciliationInvoiceSystemTransaction;
}

interface CreditCardReconciliationSideBySideProps {
  renderFixedLinkAction: (item: ReconciliationPreviewItem) => React.ReactNode;
  renderTransferAction: (item: ReconciliationPreviewItem) => React.ReactNode;
  canSelectFixedOccurrence: (item: ReconciliationPreviewItem, transaction: ReconciliationInvoiceSystemTransaction) => boolean;
  linkedFixedKeys: Set<string>;
  renderExpenseEditor: (item: ReconciliationPreviewItem) => React.ReactNode;
  preview: ReconciliationPreview;
  rows: SystemInvoiceTransactionRow[];
  identityCollisionRowIds: Set<string>;
  items: ReconciliationPreviewItem[];
  filteredItemIds: Set<string>;
  selectedItemSet: Set<string>;
  focusedPreviewItemId: string | null;
  highlightedSystemTransactionRowIds: Set<string>;
  resolvedSystemTransactionIds: Set<number>;
  focusedMatchOutsideTargetCount: number;
  focusedMatchUnresolvedCount: number;
  focusedMatchHasIdentityCollision: boolean;
  focusedSelectedSystemTransactionKey: string;
  sessionStatus: ReconciliationSessionStatus;
  targetInvoiceDetailLoading: boolean;
  targetInvoiceDetailAvailable: boolean;
  targetInvoiceDetailError: string | null;
  selectedTargetInvoice: TargetInvoiceOption | null;
  commitLoading: boolean;
  committingItemIds: string[];
  decisionItemIds: string[];
  sessionActionLoading: boolean;
  sessionTargetReady: boolean;
  mobilePanel: ReconciliationMobilePanel;
  itemRefs: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
  systemTransactionRefs: React.MutableRefObject<Record<string, HTMLLIElement | null>>;
  comparisonStatusRef: React.MutableRefObject<HTMLDivElement | null>;
  onMobilePanelChange: (panel: ReconciliationMobilePanel) => void;
  onSelectPreviewItem: (itemId: string) => void;
  onSelectSystemTransaction: (itemId: string, transactionKey: string) => void;
  onToggleImportSelection: (itemId: string, checked: boolean) => void;
  onAddCredit: (item: ReconciliationPreviewItem) => void;
  onConfirmExisting: (itemId: string, transactionId: number) => void;
  onUnconfirmExisting: (itemId: string) => void;
  onUnlinkFixed: (itemId: string) => void;
  onIgnore: (itemId: string) => void;
  onRestore: (itemId: string) => void;
  onRetryTargetInvoiceDetail: () => void;
}

function CreditCardReconciliationValueSummary({
  preview,
  analysis,
  analysisLoading,
  analysisError,
  onRequestAnalysis
}: {
  preview: ReconciliationPreview;
  analysis: ReconciliationValueAnalysisResponse | null;
  analysisLoading: boolean;
  analysisError: string | null;
  onRequestAnalysis: () => void;
}) {
  const comparison = preview.valueComparison;
  const isOpenFinance = preview.statement.sourceType === 'OPEN_FINANCE';
  const partial = preview.statement.openFinance?.provisional;
  if (!comparison) {
    return (
      <Card>
        <div className="text-sm text-text-muted">
          O resumo de valores não está disponível para esta prévia. Recarregue a conciliação.
        </div>
      </Card>
    );
  }

  const previewItemsById = new Map(preview.items.map((item) => [item.id, item]));
  const missingItemResolution = (itemId: string) =>
    previewItemsById.get(itemId)?.progress?.resolution || 'PENDING';
  const generatedAt = analysis
    ? new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short',
        timeStyle: 'short'
      }).format(new Date(analysis.generatedAt))
    : null;

  return (
    <Card>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text">Conferência dos valores</h2>
          <p className="mt-1 text-sm text-text-muted">
            Comparação entre {partial ? 'as compras da provisória' : isOpenFinance ? 'os lançamentos do Open Finance' : 'o arquivo'} e os lançamentos da fatura escolhida.
          </p>
        </div>
        <span
          className={`w-fit rounded-full border px-2.5 py-1 text-xs font-semibold ${getValueComparisonStatusClasses(
            comparison.status
          )}`}
        >
          {partial ? 'Comparação parcial' : getValueComparisonStatusLabel(comparison.status)}
        </span>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-elevated px-4 py-3">
          <div className="text-xs uppercase tracking-[0.12em] text-text-muted">
            {partial ? 'Total parcial comparável' : `Total comparável do ${isOpenFinance ? 'Open Finance' : 'arquivo'}`}
          </div>
          <div className="mt-1 text-xl font-semibold text-text">
            {formatCurrency(comparison.file.comparableAmount)}
          </div>
          <div className="mt-1 text-xs text-text-muted">
            {comparison.file.comparableItemCount} item(ns) comparável(is)
          </div>
        </div>
        <div className="rounded-xl border border-border bg-elevated px-4 py-3">
          <div className="text-xs uppercase tracking-[0.12em] text-text-muted">Fatura no Zenit</div>
          <div className="mt-1 text-xl font-semibold text-text">
            {formatCurrency(comparison.zenit.totalAmount)}
          </div>
          <div className="mt-1 text-xs text-text-muted">
            {comparison.zenit.itemCount} lançamento(s)
          </div>
        </div>
        <div className="rounded-xl border border-border bg-elevated px-4 py-3">
          <div className="text-xs uppercase tracking-[0.12em] text-text-muted">Diferença</div>
          <div className="mt-1 text-xl font-semibold text-text">
            {formatCurrency(comparison.absoluteDifferenceAmount)}
          </div>
          <div className="mt-1 text-xs text-text-muted">{getValueDifferenceLabel(comparison)}</div>
        </div>
      </div>

      <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
        {comparison.file.reportedTotalAmount !== null && (
          <div>
            <div className="text-text-muted">Total informado pelo emissor</div>
            <div className="mt-1 font-semibold text-text">
              {formatCurrency(comparison.file.reportedTotalAmount)}
            </div>
          </div>
        )}
        <div>
          <div className="text-text-muted">Líquido das linhas</div>
          <div className="mt-1 font-semibold text-text">
            {formatCurrency(comparison.file.netAmount)}
          </div>
        </div>
        <div>
          <div className="text-text-muted">Créditos e ajustes</div>
          <div className="mt-1 font-semibold text-text">
            {formatCurrency(comparison.file.creditAmount)}
          </div>
        </div>
        <div>
          <div className="text-text-muted">Pagamentos separados</div>
          <div className="mt-1 font-semibold text-text">
            {formatCurrency(comparison.file.paymentAmount)}
          </div>
        </div>
        {Number(comparison.file.balanceAmount || 0) !== 0 && (
          <div>
            <div className="text-text-muted">Saldo anterior separado</div>
            <div className="mt-1 font-semibold text-text">
              {formatCurrency(comparison.file.balanceAmount)}
            </div>
          </div>
        )}
      </div>

      <div className="mt-5 border-t border-border pt-4">
        <h3 className="font-semibold text-text">Composição da conferência</h3>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          <span className="rounded-full border border-border bg-elevated px-3 py-1.5 text-text-muted">
            {comparison.exactAmountCount} valor(es) exato(s)
          </span>
          <span className="rounded-full border border-border bg-elevated px-3 py-1.5 text-text-muted">
            {comparison.amountDivergenceCount} valor(es) divergente(s)
          </span>
          <span className="rounded-full border border-border bg-elevated px-3 py-1.5 text-text-muted">
            {comparison.missingCount} ausente(s) no Zenit
          </span>
          <span className="rounded-full border border-border bg-elevated px-3 py-1.5 text-text-muted">
            {comparison.extraCount} excedente(s) no Zenit
          </span>
          <span className="rounded-full border border-border bg-elevated px-3 py-1.5 text-text-muted">
            {comparison.ambiguousCount} ambíguo(s)
          </span>
        </div>
        <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-elevated px-3 py-2">
            <div className="text-text-muted">Diferença identificada pela composição</div>
            <div className="mt-1 font-semibold text-text">
              {formatSignedCurrency(comparison.explainedDifferenceAmount)}
            </div>
          </div>
          <div className="rounded-lg border border-border bg-elevated px-3 py-2">
            <div className="text-text-muted">Saldo ainda não explicado</div>
            <div className="mt-1 font-semibold text-text">
              {formatSignedCurrency(comparison.unexplainedDifferenceAmount)}
            </div>
          </div>
        </div>
        <p className="mt-2 text-xs text-text-subtle">
          Os sinais representam o total do Zenit menos o total comparável do {isOpenFinance ? 'Open Finance' : 'arquivo'}.
        </p>
      </div>

      {comparison.amountDivergences.length > 0 && (
        <div className="mt-5">
          <h3 className="font-semibold text-text">Valores divergentes</h3>
          <div className="mt-2 overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full divide-y divide-border text-sm">
              <thead className="bg-elevated text-left text-text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Lançamento</th>
                  <th className="px-3 py-2 text-right font-medium">{isOpenFinance ? 'Open Finance' : 'Arquivo'}</th>
                  <th className="px-3 py-2 text-right font-medium">Zenit</th>
                  <th className="px-3 py-2 text-right font-medium">Diferença</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {comparison.amountDivergences.map((item) => (
                  <tr key={`${item.itemId}:${item.matchKey}`}>
                    <td className="px-3 py-2 text-text">
                      <div>{item.sourceDescription}</div>
                      {item.transactionDescription !== item.sourceDescription && (
                        <div className="mt-0.5 text-xs text-text-muted">Zenit: {item.transactionDescription}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-text-muted">
                      {formatCurrency(item.fileAmount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-text-muted">
                      {formatCurrency(item.zenitAmount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-tone-amber">
                      {formatSignedCurrency(item.differenceAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {comparison.missingItems.length > 0 && (
        <div className="mt-5">
          <h3 className="font-semibold text-text">Itens do {isOpenFinance ? 'Open Finance' : 'arquivo'} ausentes no Zenit</h3>
          <div className="mt-2 space-y-2">
            {comparison.missingItems.map((item) => {
              const resolution = missingItemResolution(item.itemId);
              return (
                <div
                  key={item.itemId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-elevated px-3 py-2 text-sm"
                >
                  <span className="text-text">{item.description}</span>
                  <span className="flex items-center gap-3">
                    <span className="text-text-muted">
                      {resolution === 'IGNORED' ? 'Ignorado' : 'Pendente'}
                    </span>
                    <span className="font-semibold text-text">{formatCurrency(item.amount)}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {comparison.extraItems.length > 0 && (
        <div className="mt-5">
          <h3 className="font-semibold text-text">Itens excedentes no Zenit</h3>
          <div className="mt-2 space-y-2">
            {comparison.extraItems.map((item) => (
              <div
                key={item.matchKey}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-elevated px-3 py-2 text-sm"
              >
                <span className="text-text">{item.description}</span>
                <span className="font-semibold text-text">{formatCurrency(item.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {comparison.ambiguousItems.length > 0 && (
        <div className="mt-5 rounded-xl border border-red-500/30 bg-tone-red-soft px-4 py-3">
          <h3 className="font-semibold text-tone-red">Correspondências ambíguas</h3>
          <div className="mt-2 space-y-1 text-sm text-tone-red">
            {comparison.ambiguousItems.map((item) => (
              <div key={item.itemId} className="flex justify-between gap-3">
                <span>{item.description}</span>
                <span className="whitespace-nowrap">{formatCurrency(item.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {!isOpenFinance && (
      <div className="mt-5 rounded-xl border border-border bg-elevated px-4 py-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 font-semibold text-text">
              <Sparkles size={16} className="text-accent" />
              Parecer da IA
            </h3>
            <p className="mt-1 text-sm text-text-muted">
              {analysis
                ? `Parecer solicitado em ${generatedAt}.`
                : 'A IA não foi consultada. Os cálculos acima independem dela.'}
            </p>
          </div>
          <Button
            variant="outline"
            onClick={onRequestAnalysis}
            disabled={analysisLoading}
            className="flex items-center gap-2"
          >
            {analysisLoading ? (
              <RefreshCw size={16} className="animate-spin" />
            ) : (
              <Sparkles size={16} />
            )}
            {analysisLoading
              ? 'Consultando IA...'
              : analysis
                ? 'Solicitar novo parecer'
                : 'Solicitar parecer da IA'}
          </Button>
        </div>

        {analysisError && (
          <div role="alert" className="mt-3 rounded-lg border border-red-500/40 bg-tone-red-soft px-3 py-2 text-sm text-tone-red">
            {analysisError}
          </div>
        )}

        {analysis && (
          <div className="mt-4 border-l-2 border-accent pl-4">
            <div className="font-semibold text-text">{analysis.analysis.headline}</div>
            <p className="mt-2 text-sm leading-6 text-text-muted">{analysis.analysis.summary}</p>
            {analysis.analysis.findings.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-text-muted">
                {analysis.analysis.findings.map((finding, index) => (
                  <li key={`${index}:${finding}`}>{finding}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      )}
    </Card>
  );
}

function CreditCardReconciliationSideBySide({
  renderFixedLinkAction,
  renderTransferAction,
  canSelectFixedOccurrence,
  linkedFixedKeys,
  renderExpenseEditor,
  preview,
  rows,
  identityCollisionRowIds,
  items,
  filteredItemIds,
  selectedItemSet,
  focusedPreviewItemId,
  highlightedSystemTransactionRowIds,
  resolvedSystemTransactionIds,
  focusedMatchOutsideTargetCount,
  focusedMatchUnresolvedCount,
  focusedMatchHasIdentityCollision,
  focusedSelectedSystemTransactionKey,
  sessionStatus,
  targetInvoiceDetailLoading,
  targetInvoiceDetailAvailable,
  targetInvoiceDetailError,
  selectedTargetInvoice,
  commitLoading,
  committingItemIds,
  decisionItemIds,
  sessionActionLoading,
  sessionTargetReady,
  mobilePanel,
  itemRefs,
  systemTransactionRefs,
  comparisonStatusRef,
  onMobilePanelChange,
  onSelectPreviewItem,
  onSelectSystemTransaction,
  onToggleImportSelection,
  onAddCredit,
  onConfirmExisting,
  onUnconfirmExisting,
  onUnlinkFixed,
  onIgnore,
  onRestore,
  onRetryTargetInvoiceDetail
}: CreditCardReconciliationSideBySideProps) {
  const sourceName = preview.statement.sourceType === 'OPEN_FINANCE' ? 'Open Finance' : 'arquivo da fatura';
  const focusedItem = focusedPreviewItemId
    ? preview.items.find((item) => item.id === focusedPreviewItemId) || null
    : null;
  const highlightedRows = rows.filter((row) =>
    highlightedSystemTransactionRowIds.has(row.rowId)
  );
  const selectedSystemRow = focusedSelectedSystemTransactionKey
    ? rows.find((row) => row.transactionKey === focusedSelectedSystemTransactionKey) || null
    : null;
  const focusedResolution = focusedItem ? getItemResolution(focusedItem) : null;
  const focusedDecisionLoading = focusedItem
    ? decisionItemIds.includes(focusedItem.id)
    : false;
  const mutationInFlight =
    !sessionTargetReady ||
    commitLoading ||
    committingItemIds.length > 0 ||
    decisionItemIds.length > 0 ||
    sessionActionLoading;
  const focusedItemOutsideFilter = focusedItem
    ? !filteredItemIds.has(focusedItem.id)
    : false;
  const focusedMatchStatusMessage = (() => {
    if (focusedItem === null) {
      return 'Selecione um item da fatura para comparar.';
    }

    if (targetInvoiceDetailLoading) {
      return 'Carregando os lançamentos do Zenit para localizar a correspondência.';
    }

    if (targetInvoiceDetailError) {
      return 'Não foi possível verificar a correspondência nos lançamentos do Zenit.';
    }

    if (!targetInvoiceDetailAvailable) {
      return 'Os lançamentos do Zenit não estão disponíveis para verificar a correspondência.';
    }

    if (focusedMatchHasIdentityCollision) {
      return 'A identidade da possível correspondência aparece em mais de um lançamento do Zenit. Revise os lançamentos destacados.';
    }

    if (focusedResolution === 'CONFIRMED_EXISTING') {
      return focusedItem.progress?.resolutionData?.mode === 'AUTO_EXACT'
        ? 'Lançamento relacionado automaticamente nesta conciliação.'
        : 'Lancamento existente confirmado nesta conciliacao.';
    }
    if (focusedResolution === 'LINKED_FIXED') return 'Fixa vinculada nesta conciliação.';
    if (selectedSystemRow && isFixedInvoiceRow(selectedSystemRow.transaction)) {
      return `Fixa selecionada: ${selectedSystemRow.transaction.description}.`;
    }

    if (highlightedRows.length === 0) {
      if (focusedMatchOutsideTargetCount > 0 && focusedMatchUnresolvedCount > 0) {
        return 'Há possíveis correspondências fora da fatura-alvo e outras que não estão disponíveis nos lançamentos carregados.';
      }

      if (focusedMatchOutsideTargetCount > 0) {
        return 'A possível correspondência foi localizada fora da fatura-alvo selecionada.';
      }

      if (focusedMatchUnresolvedCount > 0) {
        return 'A possível correspondência foi indicada, mas não está disponível nos lançamentos carregados.';
      }

      return 'Nenhuma correspondência foi encontrada no Zenit para este item.';
    }

    if (highlightedRows.length > 1) {
      return `Mais de uma correspondência foi encontrada. Revise os ${highlightedRows.length} lançamentos destacados.`;
    }

    if (getDisplayedItemStatus(focusedItem) === 'OK') {
      return 'Correspondência encontrada e classificada como OK.';
    }

    return `Possível correspondência destacada. ${getReasonLabel(focusedItem)}`;
  })();

  return (
    <div className="space-y-3">
      <div
        role="group"
        aria-label="Painel da comparação"
        className="grid grid-cols-2 rounded-xl border border-border bg-elevated p-1 lg:hidden"
      >
        <button
          type="button"
          aria-pressed={mobilePanel === 'FILE'}
          onClick={() => onMobilePanelChange('FILE')}
          className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
            mobilePanel === 'FILE'
              ? 'bg-accent text-on-accent'
              : 'text-text-muted hover:bg-elevated hover:text-text'
          }`}
        >
          Fatura
        </button>
        <button
          type="button"
          aria-pressed={mobilePanel === 'ZENIT'}
          onClick={() => onMobilePanelChange('ZENIT')}
          className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
            mobilePanel === 'ZENIT'
              ? 'bg-accent text-on-accent'
              : 'text-text-muted hover:bg-elevated hover:text-text'
          }`}
        >
          Zenit
        </button>
      </div>

      <div className="grid h-[clamp(32rem,68vh,46rem)] min-h-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section
          className={`${mobilePanel === 'FILE' ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-md lg:flex`}
        >
          <div className="shrink-0 border-b border-border bg-surface px-4 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-text">Itens do {sourceName}</h2>
                <p className="mt-1 text-sm text-text-muted">
                  Selecione um item para localizar sua possível correspondência no Zenit.
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-border px-2.5 py-1 text-xs text-text-muted">
                {items.length}
              </span>
            </div>
          </div>

          <div
            role="region"
            aria-label={`Itens do ${sourceName}`}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3"
          >
            {items.length > 0 ? (
              <ul aria-label={`Itens analisados do ${sourceName}`} className="space-y-2">
                {items.map((item) => {
                  const selectable = isManuallyImportable(item);
                  const itemCommitLoading = committingItemIds.includes(item.id);
                  const isSelected = focusedPreviewItemId === item.id;
                  const isOutsideFilter = !filteredItemIds.has(item.id);
                  const bankDateLabel = item.purchaseDate
                    ? formatCalendarDate(item.purchaseDate)
                    : `Referência ${formatReference(
                        preview.statement.referenceMonth,
                        preview.statement.referenceYear
                      )}`;

                  return (
                    <li
                      key={item.id}
                      data-reconciliation-item-id={item.id}
                      className={`rounded-lg border px-4 py-3 transition-colors focus-within:border-accent ${
                        isSelected
                          ? 'border-accent bg-accent/10 ring-1 ring-accent/30'
                          : 'border-border bg-elevated'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          aria-label={`Selecionar item ${item.sequence} para importação`}
                          checked={selectedItemSet.has(item.id)}
                          disabled={
                            !selectable ||
                            mutationInFlight ||
                            sessionStatus === 'COMPLETED'
                          }
                          onChange={(event) =>
                            onToggleImportSelection(item.id, event.target.checked)
                          }
                          className="mt-1 h-4 w-4 shrink-0 rounded border-border-strong bg-background text-accent focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
                        />
                        <button
                          ref={(node) => {
                            itemRefs.current[item.id] = node;
                          }}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => onSelectPreviewItem(item.id)}
                          className="min-w-0 flex-1 text-left focus:outline-none"
                        >
                          <span className="flex items-start justify-between gap-3">
                            <span className="min-w-0">
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="text-xs uppercase tracking-[0.16em] text-text-subtle">
                                  Item {item.sequence}
                                </span>
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${getStatusClasses(getDisplayedItemStatus(item))}`}
                                >
                                  {getItemStatusLabel(item)}
                                </span>
                                <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-text-muted">
                                  {getSectionLabel(item.sourceSection)}
                                </span>
                                {getItemResolution(item) !== 'PENDING' && (
                                  <span className="rounded-full border border-violet-500/40 bg-tone-violet-soft px-2 py-0.5 text-[11px] text-tone-violet">
                                    {getResolutionLabel(
                                      getItemResolution(item),
                                      item.progress?.resolutionData
                                    )}
                                  </span>
                                )}
                                {isOutsideFilter && (
                                  <span className="rounded-full border border-amber-500/40 bg-tone-amber-soft px-2 py-0.5 text-[11px] text-tone-amber">
                                    Fora do filtro atual
                                  </span>
                                )}
                              </span>
                              <span className="mt-2 block font-medium text-text">
                                {item.sourceDescription}
                              </span>
                              <CardBankMetadata item={item} />
                              <span className="mt-1 block text-sm text-text-muted">
                                {bankDateLabel} • parcela{' '}
                                {formatInstallmentLabel(
                                  item.installmentNumber,
                                  item.totalInstallments
                                )}
                                {item.cardSuffix ? ` • cartão final ${item.cardSuffix}` : ''}
                              </span>
                              {shouldShowMatchReason(item) && (
                                <span className="mt-2 block text-sm text-text-muted">
                                  {getReasonLabel(item)}
                                </span>
                              )}
                              {item.nonImportableReason && (
                                <span className="mt-1 block text-sm text-tone-amber">
                                  {item.nonImportableReason}
                                </span>
                              )}
                              {isSelected &&
                                getItemResolution(item) !== 'CONFIRMED_EXISTING' && (
                                  <>
                                    <span className="mt-2 block text-xs font-medium text-accent">
                                      {focusedMatchStatusMessage}
                                    </span>
                                    <span className="sr-only">
                                      Item selecionado para comparação.
                                    </span>
                                  </>
                                )}
                            </span>
                            <span className="shrink-0 text-right">
                              <span className="block font-semibold text-text">
                                {formatCurrency(item.amount)}
                              </span>
                              {itemCommitLoading && (
                                <span className="mt-1 flex items-center justify-end gap-1 text-xs text-text-muted">
                                  <RefreshCw size={12} className="animate-spin" />
                                  Processando
                                </span>
                              )}
                            </span>
                          </span>
                        </button>
                      </div>
                      {selectable && renderExpenseEditor(item)}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="rounded-lg border border-dashed border-border bg-elevated px-4 py-8 text-center text-sm text-text-muted">
                Nenhum item encontrado para o filtro atual.
              </div>
            )}
          </div>
        </section>

        <section
          className={`${mobilePanel === 'ZENIT' ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-md lg:flex`}
        >
          <div className="shrink-0 border-b border-border bg-surface px-4 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-text">Lançamentos da fatura no Zenit</h2>
                <p className="mt-1 text-sm text-text-muted">
                  {selectedTargetInvoice
                    ? `Fatura ${formatReference(
                        selectedTargetInvoice.referenceMonth,
                        selectedTargetInvoice.referenceYear
                      )}.`
                    : 'Selecione a fatura-alvo.'}
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-border px-2.5 py-1 text-xs text-text-muted">
                {rows.length}
              </span>
            </div>

            <div
              ref={comparisonStatusRef}
              role="status"
              aria-live="polite"
              tabIndex={-1}
              className={`mt-3 rounded-lg border px-3 py-2 text-sm ${
                focusedItem === null || targetInvoiceDetailLoading
                  ? 'border-border bg-elevated text-text-muted'
                  : targetInvoiceDetailError
                    ? 'border-red-500/40 bg-tone-red-soft text-tone-red'
                    : !targetInvoiceDetailAvailable
                      ? 'border-border bg-elevated text-text-muted'
                      : focusedMatchHasIdentityCollision
                        ? 'border-amber-500/40 bg-tone-amber-soft text-tone-amber'
                        : focusedResolution === 'CONFIRMED_EXISTING'
                          ? 'border-green-500/40 bg-tone-green-soft text-tone-green'
                        : highlightedRows.length === 0
                          ? 'border-border bg-elevated text-text-muted'
                          : highlightedRows.length > 1
                            ? 'border-amber-500/40 bg-tone-amber-soft text-tone-amber'
                            : getDisplayedItemStatus(focusedItem) === 'OK'
                              ? 'border-green-500/40 bg-tone-green-soft text-tone-green'
                              : 'border-amber-500/40 bg-tone-amber-soft text-tone-amber'
              }`}
            >
              {focusedMatchStatusMessage}
              {!targetInvoiceDetailLoading &&
                !targetInvoiceDetailError &&
                focusedMatchOutsideTargetCount > 0 &&
                highlightedRows.length > 0 && (
                  <span className="block pt-1 text-xs">
                    {focusedMatchOutsideTargetCount === 1
                      ? 'Há também uma correspondência fora da fatura-alvo.'
                      : `Há também ${focusedMatchOutsideTargetCount} correspondências fora da fatura-alvo.`}
                  </span>
                )}
              {!targetInvoiceDetailLoading &&
                !targetInvoiceDetailError &&
                focusedMatchUnresolvedCount > 0 &&
                highlightedRows.length > 0 && (
                  <span className="block pt-1 text-xs">
                    {focusedMatchUnresolvedCount === 1
                      ? 'Há também uma correspondência indisponível nos lançamentos carregados.'
                      : `Há também ${focusedMatchUnresolvedCount} correspondências indisponíveis nos lançamentos carregados.`}
                  </span>
                )}
            </div>
            {focusedItem && sessionStatus === 'OPEN' && (
              <div className="mt-3 flex flex-wrap items-start gap-2">
                {renderTransferAction(focusedItem)}
                {renderFixedLinkAction(focusedItem)}
                {focusedResolution === 'PENDING' && focusedItem.canImportAsCredit && !isImportBlocked(focusedItem) && !isOpenFinanceExactMatch(focusedItem) && (
                  <Button
                    variant="accent"
                    onClick={() => onAddCredit(focusedItem)}
                    disabled={mutationInFlight}
                  >
                    Lançar como crédito
                  </Button>
                )}
                {focusedResolution === 'PENDING' &&
                  !isConfirmationBlocked(focusedItem) &&
                  focusedItem.status !== 'NOT_IMPORTABLE' &&
                  selectedSystemRow?.transaction.id && !usesFixedLink(focusedItem, selectedSystemRow.transaction) && (
                  <Button
                    variant="accent"
                    onClick={() =>
                      onConfirmExisting(focusedItem.id, selectedSystemRow.transaction.id as number)
                    }
                    disabled={mutationInFlight || focusedDecisionLoading}
                  >
                    {focusedDecisionLoading
                      ? 'Salvando...'
                      : 'Confirmar correspondencia existente'}
                  </Button>
                )}
                {canIgnoreItem(focusedItem) && (
                  <Button
                    variant="outline"
                    onClick={() => onIgnore(focusedItem.id)}
                    disabled={mutationInFlight || focusedDecisionLoading}
                  >
                    {focusedDecisionLoading ? 'Salvando...' : 'Ignorar item'}
                  </Button>
                )}
                {focusedResolution === 'IGNORED' && (
                  <Button
                    variant="outline"
                    onClick={() => onRestore(focusedItem.id)}
                    disabled={mutationInFlight || focusedDecisionLoading}
                  >
                    {focusedDecisionLoading ? 'Salvando...' : 'Voltar a conferir'}
                  </Button>
                )}
                {focusedResolution === 'CONFIRMED_EXISTING' && (
                  <>
                    <Button
                      variant="outline"
                      onClick={() => onUnconfirmExisting(focusedItem.id)}
                      disabled={mutationInFlight || focusedDecisionLoading}
                    >
                      {focusedDecisionLoading
                        ? 'Removendo vínculo...'
                        : 'Remover vínculo'}
                    </Button>
                    <span className="basis-full text-xs text-text-muted">
                      Remove apenas a confirmação desta conciliação; o lançamento financeiro não
                      será alterado.
                    </span>
                  </>
                )}
                {focusedResolution === 'LINKED_FIXED' && (
                  <>
                    <Button
                      variant="outline"
                      onClick={() => onUnlinkFixed(focusedItem.id)}
                      disabled={mutationInFlight || focusedDecisionLoading}
                    >
                      {focusedDecisionLoading
                        ? 'Removendo vínculo...'
                        : 'Remover vínculo'}
                    </Button>
                    <span className="basis-full text-xs text-text-muted">
                      Remover o vínculo preserva a recorrência e os lançamentos existentes.
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div
            role="region"
            aria-label="Lançamentos da fatura no Zenit"
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3"
          >
            {targetInvoiceDetailLoading ? (
              <div className="space-y-2" aria-label="Carregando lançamentos do Zenit">
                {[0, 1, 2, 3].map((index) => (
                  <div key={index} className="h-24 animate-pulse rounded-lg bg-elevated" />
                ))}
              </div>
            ) : targetInvoiceDetailError ? (
              <div
                role="alert"
                className="rounded-lg border border-red-500/40 bg-tone-red-soft px-4 py-5 text-sm text-tone-red"
              >
                <div>{targetInvoiceDetailError}</div>
                <button
                  type="button"
                  onClick={onRetryTargetInvoiceDetail}
                  className="mt-3 rounded-lg border border-red-400/50 px-3 py-1.5 font-medium text-tone-red transition-colors hover:bg-tone-red-soft"
                >
                  Tentar novamente
                </button>
              </div>
            ) : rows.length > 0 ? (
              <ul aria-label="Lançamentos analisados no Zenit" className="space-y-2">
                {rows.map(({ rowId, transactionKey, transaction }) => {
                  const isHighlighted = highlightedSystemTransactionRowIds.has(rowId);
                  const isAmbiguousHighlight = isHighlighted && highlightedRows.length > 1;
                  const hasIdentityCollision = identityCollisionRowIds.has(rowId);
                  const isExternalSettlement = Boolean(
                    transaction.isExternalCreditCardSettlement
                  );
                  const isAlreadyClaimed = linkedFixedKeys.has(transactionKey) || Boolean(
                    transaction.id && resolvedSystemTransactionIds.has(transaction.id)
                  );
                  const canSelect =
                    focusedItem && !isConfirmationBlocked(focusedItem) && focusedResolution === 'PENDING' && !isExternalSettlement && !isAlreadyClaimed &&
                    (!usesFixedLink(focusedItem, transaction) || canSelectFixedOccurrence(focusedItem, transaction));

                  return (
                    <li
                      key={rowId}
                      ref={(node) => {
                        systemTransactionRefs.current[rowId] = node;
                      }}
                      tabIndex={-1}
                      data-reconciliation-transaction-key={transactionKey}
                      data-reconciliation-highlighted={isHighlighted}
                      className={`rounded-lg border px-4 py-3 transition-colors ${
                        isHighlighted
                          ? isAmbiguousHighlight ||
                            (focusedItem && getDisplayedItemStatus(focusedItem) !== 'OK')
                            ? 'border-amber-400/70 bg-tone-amber-soft ring-1 ring-amber-400/30'
                            : 'border-green-400/70 bg-tone-green-soft ring-1 ring-green-400/30'
                          : 'border-border bg-elevated'
                      }`}
                    >
                      <button
                        type="button"
                        aria-pressed={
                          focusedSelectedSystemTransactionKey === transactionKey
                        }
                        disabled={
                          !canSelect ||
                          mutationInFlight ||
                          sessionStatus === 'COMPLETED'
                        }
                        onClick={() => {
                          if (focusedItem) {
                            onSelectSystemTransaction(focusedItem.id, transactionKey);
                          }
                        }}
                        className="flex w-full items-start justify-between gap-3 text-left disabled:cursor-default"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-text">{transaction.description}</div>
                          {focusedResolution === 'PENDING' && focusedItem?.historySuggestedMatchKey === transactionKey && (
                            <HistoricalMatchLabel item={focusedItem} />
                          )}
                          <div className="mt-1 text-sm text-text-muted">
                            {getSystemTransactionDateLabel(transaction)} • parcela{' '}
                            {formatInstallmentLabel(
                              transaction.installmentNumber ?? null,
                              transaction.totalInstallments ?? null
                            )}
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            {isFixedInvoiceRow(transaction) && (
                              <span className="rounded-full border border-sky-500/40 bg-tone-sky-soft px-2 py-0.5 text-[11px] font-medium text-tone-sky">
                                {transaction.id == null ? 'Fixa projetada' : 'Fixa lançada'}
                              </span>
                            )}
                            {isExternalSettlement && (
                              <span className="rounded-full border border-border-strong bg-elevated/10 px-2 py-0.5 text-[11px] font-medium text-text-muted">
                                Liquidada fora do sistema
                              </span>
                            )}
                            {isAlreadyClaimed && (
                              <span className="rounded-full border border-violet-500/40 bg-tone-violet-soft px-2 py-0.5 text-[11px] font-medium text-tone-violet">
                                Ja utilizado nesta conciliacao
                              </span>
                            )}
                            {hasIdentityCollision && (
                              <span className="rounded-full border border-amber-500/40 bg-tone-amber-soft px-2 py-0.5 text-[11px] font-medium text-tone-amber">
                                Identidade duplicada
                              </span>
                            )}
                            {transaction.category && (
                              <span
                                className="rounded-full px-2 py-0.5 text-[11px] font-medium text-text"
                                style={{ backgroundColor: transaction.category.color }}
                              >
                                {transaction.category.name}
                              </span>
                            )}
                          </div>
                          {isHighlighted && (
                            <span className="sr-only">
                              Correspondência destacada para o item selecionado da fatura.
                            </span>
                          )}
                        </div>
                        <div className="shrink-0 text-sm font-semibold text-text">
                          {formatCurrency(transaction.amount)}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="rounded-lg border border-dashed border-border bg-elevated px-4 py-8 text-center text-sm text-text-muted">
                {targetInvoiceDetailAvailable
                  ? 'A fatura selecionada não possui lançamentos no Zenit.'
                  : 'Os lançamentos da fatura selecionada não estão disponíveis para comparação.'}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function CreditCardReconciliationPageInner() {
  const router = useRouter();
  const { addToast } = useToast();
  const confirmation = useConfirmation();
  const accountId = Number(router.query.accountId);

  const [card, setCard] = useState<CreditCardAccount | null>(null);
  const [loadingCard, setLoadingCard] = useState(true);
  const [invoices, setInvoices] = useState<ReconciliationInvoiceListItem[]>([]);
  const [invoicesLoading, setInvoicesLoading] = useState(true);
  const openFinance = useCreditCardOpenFinance(Boolean(card));
  const cardLink = openFinance.linkFor(accountId);
  const [bankData, setBankData] = useState<OpenFinanceBills | null>(null);
  const [bankLoading, setBankLoading] = useState(false);
  const [billKey, setBillKey] = useState('');
  const [provisionalItemKeys, setProvisionalItemKeys] = useState<string[]>([]);
  const [showSource, setShowSource] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileBase64, setFileBase64] = useState('');
  const [fileSourceType, setFileSourceType] = useState<CreditCardReconciliationSourceType | null>(null);
  const [session, setSession] = useState<ReconciliationSession | null>(null);
  const [sessionProgress, setSessionProgress] = useState<ReconciliationProgress | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionReadyTargetKey, setSessionReadyTargetKey] = useState('');
  const [sessionActionLoading, setSessionActionLoading] = useState<
    'START' | 'STATUS' | 'RESET' | 'REFRESH' | null
  >(null);
  const [decisionItemIds, setDecisionItemIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<ReconciliationPreview | null>(null);
  const [commitResult, setCommitResult] = useState<ReconciliationCommitResult | null>(null);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, Partial<ReconciliationItemDraft>>>({});
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<ReconciliationFilter>('ALL');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [commitLoading, setCommitLoading] = useState(false);
  const [committingItemIds, setCommittingItemIds] = useState<string[]>([]);
  const [creditItemId, setCreditItemId] = useState<string | null>(null);
  const creditItem = creditItemId ? preview?.items.find(item => item.id === creditItemId) : null;
  const [selectedTargetInvoiceKey, setSelectedTargetInvoiceKey] = useState('');
  const [targetInvoiceDetail, setTargetInvoiceDetail] =
    useState<ReconciliationTargetInvoiceDetail | null>(null);
  const [targetInvoiceDetailLoading, setTargetInvoiceDetailLoading] = useState(false);
  const [targetInvoiceDetailError, setTargetInvoiceDetailError] = useState<string | null>(null);
  const [localSystemSelections, setLocalSystemSelections] = useState<Record<string, string>>({});
  const [reconciliationViewMode, setReconciliationViewMode] =
    useState<ReconciliationViewMode>('DETAILED');
  const [valueAnalysis, setValueAnalysis] =
    useState<ReconciliationValueAnalysisResponse | null>(null);
  const [valueAnalysisLoading, setValueAnalysisLoading] = useState(false);
  const [valueAnalysisError, setValueAnalysisError] = useState<string | null>(null);
  const [focusedPreviewItemId, setFocusedPreviewItemId] = useState<string | null>(null);
  const [reconciliationMobilePanel, setReconciliationMobilePanel] =
    useState<ReconciliationMobilePanel>('FILE');
  const commitInFlightItemIdsRef = useRef<Set<string>>(new Set());
  const batchCommitInFlightRef = useRef(false);
  const targetInvoiceDetailRequestIdRef = useRef(0);
  const sessionRequestIdRef = useRef(0);
  const valueAnalysisRequestIdRef = useRef(0);
  const reconciliationListScrollYRef = useRef<number | null>(null);
  const selectedTargetInvoiceKeyRef = useRef(selectedTargetInvoiceKey);
  const fileReadRequestIdRef = useRef(0);
  const previewRequestIdRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const comparisonItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const systemTransactionRefs = useRef<Record<string, HTMLLIElement | null>>({});
  const comparisonStatusRef = useRef<HTMLDivElement | null>(null);

  const reconciliationSourceType = useMemo(
    () => getCreditCardReconciliationSourceType(card?.bank, card?.bankCode, card?.bankName),
    [card]
  );
  const activeSourceType = fileSourceType || reconciliationSourceType;
  const sourceConfig = activeSourceType
    ? RECONCILIATION_SOURCE_CONFIG[activeSourceType]
    : null;
  const isOpenFinancePreview = preview?.statement.sourceType === 'OPEN_FINANCE';
  const isProvisional = Boolean(isOpenFinancePreview && preview?.statement.openFinance?.provisional);
  const issuerComparison = getIssuerComparison(preview);
  const targetInvoiceOptions = useMemo(
    () => buildTargetInvoiceOptions(card, invoices, bankData?.bills),
    [card, invoices, bankData]
  );
  const selectedTargetInvoice = useMemo(
    () =>
      targetInvoiceOptions.find((option) => option.key === selectedTargetInvoiceKey) || null,
    [selectedTargetInvoiceKey, targetInvoiceOptions]
  );
  const bankTargets = useMemo(() => {
    const targets = new Map<string, TargetInvoiceOption>();
    for (const bill of bankData?.bills ?? []) {
      const target = targetInvoiceOptions.find(option => matchesBankBill(card, option, bill));
      if (target) targets.set(bill.key, target);
    }
    return targets;
  }, [bankData, card, targetInvoiceOptions]);
  const hasMatchingBill = Boolean(
    cardLink?.active && selectedTargetInvoice && bankTargets.get(billKey)?.key === selectedTargetInvoice.key
  );
  const startingProvisional = Boolean(cardLink?.active && bankData && !billKey && provisionalItemKeys.length);
  const targetInvoiceTransactions = useMemo(
    () => targetInvoiceDetail?.transactions || [],
    [targetInvoiceDetail]
  );
  const targetReference = selectedTargetInvoice
    ? buildInvoiceReferenceKey(selectedTargetInvoice.referenceYear, selectedTargetInvoice.referenceMonth) : '';
  const fixedRowsByOccurrence = useMemo(() => {
    const rows = new Map<string, ReconciliationInvoiceSystemTransaction | null>();
    for (const transaction of targetInvoiceTransactions) {
      const target = fixedOccurrenceTarget(transaction, targetReference);
      if (target) rows.set(target.occurrenceKey, rows.has(target.occurrenceKey) ? null : transaction);
    }
    return rows;
  }, [targetInvoiceTransactions, targetReference]);
  const targetInvoiceTransactionRows = useMemo<SystemInvoiceTransactionRow[]>(
    () => {
      const keyOccurrences = new Map<string, number>();

      return targetInvoiceTransactions.map((transaction) => {
        const transactionKey = getSystemInvoiceTransactionKey(transaction);
        const keyOccurrence = (keyOccurrences.get(transactionKey) || 0) + 1;
        keyOccurrences.set(transactionKey, keyOccurrence);

        return {
          rowId:
            keyOccurrence === 1
              ? transactionKey
              : `${transactionKey}:duplicate:${keyOccurrence}`,
          transactionKey,
          aliases: getSystemInvoiceTransactionAliases(transaction),
          transaction
        };
      });
    },
    [targetInvoiceTransactions]
  );
  const targetInvoiceTransactionsByKey = useMemo(() => {
    const transactionsByKey = new Map<string, ReconciliationInvoiceSystemTransaction>();
    const duplicateKeys = new Set<string>();

    targetInvoiceTransactions.forEach((transaction) => {
      const transactionKey = getSystemInvoiceTransactionKey(transaction);

      if (transactionsByKey.has(transactionKey)) {
        transactionsByKey.delete(transactionKey);
        duplicateKeys.add(transactionKey);
        return;
      }

      if (!duplicateKeys.has(transactionKey)) {
        transactionsByKey.set(transactionKey, transaction);
      }
    });

    return transactionsByKey;
  }, [targetInvoiceTransactions]);
  const targetInvoiceRowIdsByIdentityKey = useMemo(() => {
    const rowIdsByIdentityKey = new Map<string, Set<string>>();

    targetInvoiceTransactionRows.forEach((row) => {
      new Set([row.transactionKey, ...row.aliases]).forEach((identityKey) => {
        const rowIds = rowIdsByIdentityKey.get(identityKey) || new Set<string>();
        rowIds.add(row.rowId);
        rowIdsByIdentityKey.set(identityKey, rowIds);
      });
    });

    return rowIdsByIdentityKey;
  }, [targetInvoiceTransactionRows]);
  const identityCollisionRowIds = useMemo(() => {
    const collisionRowIds = new Set<string>();

    targetInvoiceRowIdsByIdentityKey.forEach((rowIds) => {
      if (rowIds.size > 1) {
        rowIds.forEach((rowId) => collisionRowIds.add(rowId));
      }
    });

    return collisionRowIds;
  }, [targetInvoiceRowIdsByIdentityKey]);
  const previewMatchedTransactionKeys = useMemo(() => {
    if (!preview) {
      return new Set<string>();
    }

    return preview.items.reduce((keys, item) => {
      item.matchedTransactions.forEach((transaction) => {
        getMatchedTransactionSystemAliases(transaction).forEach((alias) => keys.add(alias));
      });
      return keys;
    }, new Set<string>());
  }, [preview]);
  const resolvedSystemTransactionIds = useMemo(() => {
    if (!preview) {
      return new Set<number>();
    }

    return preview.items.reduce((transactionIds, item) => {
      if (getItemResolution(item) !== 'PENDING') {
        item.progress?.transactionIds?.forEach((transactionId) =>
          transactionIds.add(transactionId)
        );
      }

      return transactionIds;
    }, new Set<number>());
  }, [preview]);
  const linkedFixedKeys = useMemo(() => {
    const claimed = new Set<string>();
    for (const item of preview?.items ?? []) {
      const key = getLinkedFixedKey(item);
      if (key) claimed.add(key);
      const occurrenceKey = item.progress?.resolutionData?.occurrenceKey;
      if (getItemResolution(item) === 'LINKED_FIXED' && typeof occurrenceKey === 'string') {
        const row = fixedRowsByOccurrence.get(occurrenceKey);
        if (row) claimed.add(getSystemInvoiceTransactionKey(row));
      }
    }
    return claimed;
  }, [preview, fixedRowsByOccurrence]);

  const previewItemSystemMatchResolutions = useMemo(() => {
    const resolutions = new Map<string, PreviewItemSystemMatchResolution>();

    if (!preview) {
      return resolutions;
    }

    preview.items.forEach((item) => {
      resolutions.set(
        item.id,
        resolvePreviewItemSystemMatches({
          item,
          localSelectionKey: localSystemSelections[item.id] || getLinkedFixedKey(item) || undefined,
          rowIdsByIdentityKey: targetInvoiceRowIdsByIdentityKey,
          targetInvoiceReference: selectedTargetInvoice
            ? formatReference(
                selectedTargetInvoice.referenceMonth,
                selectedTargetInvoice.referenceYear
              )
            : null
        })
      );
    });

    return resolutions;
  }, [
    localSystemSelections,
    preview,
    selectedTargetInvoice,
    targetInvoiceRowIdsByIdentityKey
  ]);

  const focusedMatchResolution = useMemo<PreviewItemSystemMatchResolution>(() => {
    if (focusedPreviewItemId) {
      const resolution = previewItemSystemMatchResolutions.get(focusedPreviewItemId);
      if (resolution) {
        return resolution;
      }
    }

    return {
      rowIds: new Set<string>(),
      outsideTargetCount: 0,
      unresolvedCount: 0,
      hasIdentityCollision: false
    };
  }, [focusedPreviewItemId, previewItemSystemMatchResolutions]);

  const displayedStatusCounts = useMemo<Record<ReconciliationItemStatus, number>>(() => {
    const counts: Record<ReconciliationItemStatus, number> = {
      OK: 0,
      SIMILAR: 0,
      PENDING: 0,
      NOT_IMPORTABLE: 0
    };

    preview?.items.forEach((item) => {
      counts[getDisplayedItemStatus(item)] += 1;
    });

    return counts;
  }, [preview]);

  const filteredItems = useMemo(() => {
    if (!preview) {
      return [];
    }

    if (statusFilter === 'ALL') {
      return preview.items;
    }

    return preview.items.filter(
      (item) => getDisplayedItemStatus(item) === statusFilter
    );
  }, [preview, statusFilter]);

  const filteredItemIds = useMemo(
    () => new Set(filteredItems.map((item) => item.id)),
    [filteredItems]
  );

  const sideBySideItems = useMemo(() => {
    if (!preview) {
      return [];
    }

    return preview.items.filter(
      (item) => filteredItemIds.has(item.id) || item.id === focusedPreviewItemId
    );
  }, [filteredItemIds, focusedPreviewItemId, preview]);

  const selectedItemSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);

  const selectableItems = useMemo(() => {
    if (!preview) {
      return [];
    }

    return preview.items.filter(isManuallyImportable);
  }, [preview]);
  const selectableItemIds = useMemo(
    () => selectableItems.map((item) => item.id),
    [selectableItems]
  );
  const selectableAmount = useMemo(
    () =>
      selectableItems
        .reduce((sum, item) => sum + Number(item.signedAmount), 0)
        .toFixed(2),
    [selectableItems]
  );
  const allSelectableItemsSelected =
    selectableItemIds.length > 0 &&
    selectableItemIds.every((itemId) => selectedItemSet.has(itemId));

  const selectedItems = useMemo(() => {
    if (!preview) {
      return [];
    }

    return preview.items.filter((item) => selectedItemSet.has(item.id));
  }, [preview, selectedItemSet]);

  const selectedAmount = useMemo(
    () => selectedItems.reduce((sum, item) => sum + Number(item.amount), 0),
    [selectedItems]
  );

  const categoryNames = useMemo(
    () => new Map(categories.map((category) => [String(category.id), category.name])),
    [categories]
  );
  const itemDrafts = useMemo(() => {
    const drafts: Record<string, ReconciliationItemDraft> = {};
    for (const item of preview?.items ?? []) {
      const draft = { ...initialItemDraft(item), ...draftEdits[item.id] };
      drafts[item.id] = {
        description: draft.description,
        categoryId: categoryNames.has(draft.categoryId) ? draft.categoryId : ''
      };
    }
    return drafts;
  }, [categoryNames, draftEdits, preview]);

  const selectedDraftIssues = useMemo(() => {
    return selectedItems.reduce(
      (summary, item) => {
        const draft = itemDrafts[item.id];

        if (!draft.description.trim()) {
          summary.missingDescriptionCount += 1;
        }

        if (!draft.categoryId) {
          summary.missingCategoryCount += 1;
        }

        return summary;
      },
      {
        missingDescriptionCount: 0,
        missingCategoryCount: 0
      }
    );
  }, [itemDrafts, selectedItems]);
  const displayedSessionProgress = useMemo(
    () => sessionProgress || buildProgressFromPreview(preview),
    [preview, sessionProgress]
  );
  const sessionCompleted = session?.status === 'COMPLETED';
  const hasPendingSingleCommit = committingItemIds.length > 0;
  const hasDecisionInFlight = decisionItemIds.length > 0;
  const selectedSessionTargetKey = selectedTargetInvoice
    ? `${accountId}:${selectedTargetInvoice.key}`
    : '';
  const sessionTargetReady = Boolean(
    selectedTargetInvoice &&
      !sessionLoading &&
      sessionReadyTargetKey === selectedSessionTargetKey
  );
  const sourceBusy =
    invoicesLoading ||
    previewLoading ||
    commitLoading ||
    hasPendingSingleCommit ||
    hasDecisionInFlight ||
    sessionLoading ||
    sessionActionLoading !== null;
  const fileSelectionDisabled = sourceBusy || bankLoading || !sessionTargetReady || sessionCompleted;

  useEffect(() => {
    if (!router.isReady || Number.isNaN(accountId)) {
      return;
    }

    setProvisionalItemKeys([]);
    setBankData(null);
    setBillKey('');
    void fetchCard();
    void fetchInvoices();
    void fetchCategories();
  }, [accountId, router.isReady]);

  useEffect(() => {
    if (targetInvoiceOptions.length === 0) {
      if (selectedTargetInvoiceKey) {
        transitionToTargetInvoice('');
      }
      return;
    }

    if (selectedTargetInvoiceKey && targetInvoiceOptions.some((option) => option.key === selectedTargetInvoiceKey)) {
      return;
    }

    transitionToTargetInvoice(targetInvoiceOptions[0]!.key);
  }, [selectedTargetInvoiceKey, targetInvoiceOptions]);

  useEffect(() => {
    selectedTargetInvoiceKeyRef.current = selectedTargetInvoiceKey;
  }, [selectedTargetInvoiceKey]);

  useEffect(() => {
    if (!router.isReady || Number.isNaN(accountId) || !selectedTargetInvoice) {
      targetInvoiceDetailRequestIdRef.current += 1;
      setTargetInvoiceDetail(null);
      setTargetInvoiceDetailLoading(false);
      setTargetInvoiceDetailError(null);
      return;
    }

    void fetchTargetInvoiceDetail(selectedTargetInvoice);
  }, [accountId, router.isReady, selectedTargetInvoice]);

  useEffect(() => {
    if (!router.isReady || Number.isNaN(accountId) || !selectedTargetInvoice) {
      sessionRequestIdRef.current += 1;
      fileReadRequestIdRef.current += 1;
      setSession(null);
      setSessionProgress(null);
      setSessionLoading(false);
      setSessionReadyTargetKey('');
      setFileName(null);
      setFileBase64('');
      setFileSourceType(null);
      setPreview(null);
      setCommitResult(null);
      return;
    }

    void fetchReconciliationSession(selectedTargetInvoice);
  }, [accountId, router.isReady, selectedTargetInvoiceKey]);

  useEffect(() => {
    if (targetInvoiceTransactionsByKey.size === 0) {
      return;
    }

    setLocalSystemSelections((current) => {
      let changed = false;
      const nextEntries = Object.entries(current).filter(([, transactionKey]) => {
        const transaction = targetInvoiceTransactionsByKey.get(transactionKey);
        const exists = transaction && !transaction.isExternalCreditCardSettlement &&
          !linkedFixedKeys.has(transactionKey) && !identityCollisionRowIds.has(transactionKey) &&
          (transaction.id == null || !resolvedSystemTransactionIds.has(transaction.id));

        if (!exists) {
          changed = true;
        }

        return exists;
      });

      return changed ? Object.fromEntries(nextEntries) : current;
    });
  }, [targetInvoiceTransactionsByKey, linkedFixedKeys, identityCollisionRowIds, resolvedSystemTransactionIds]);

  useEffect(() => {
    if (
      focusedPreviewItemId &&
      !preview?.items.some((item) => item.id === focusedPreviewItemId)
    ) {
      setFocusedPreviewItemId(null);
    }
  }, [focusedPreviewItemId, preview]);

  useEffect(() => {
    if (reconciliationViewMode !== 'SIDE_BY_SIDE' || !focusedPreviewItemId) {
      return;
    }

    const firstHighlightedRowId = targetInvoiceTransactionRows.find((row) =>
      focusedMatchResolution.rowIds.has(row.rowId)
    )?.rowId;

    const scrollTimer = window.setTimeout(() => {
      comparisonItemRefs.current[focusedPreviewItemId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'nearest'
      });

      if (firstHighlightedRowId) {
        systemTransactionRefs.current[firstHighlightedRowId]?.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest'
        });
      }

      const isMobileComparison =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 1023px)').matches;

      if (isMobileComparison && reconciliationMobilePanel === 'ZENIT') {
        const focusTarget = firstHighlightedRowId
          ? systemTransactionRefs.current[firstHighlightedRowId]
          : comparisonStatusRef.current;
        focusTarget?.focus({ preventScroll: true });
      }
    }, 0);

    return () => window.clearTimeout(scrollTimer);
  }, [
    focusedMatchResolution,
    focusedPreviewItemId,
    reconciliationMobilePanel,
    reconciliationViewMode,
    targetInvoiceTransactionRows
  ]);

  async function fetchCard() {
    setLoadingCard(true);

    try {
      const response = await api.get('/financial/credit-cards');
      const nextCard =
        (response.data || []).find((entry: CreditCardAccount) => entry.id === accountId) || null;
      setCard(nextCard);
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar cartao', 'error');
    } finally {
      setLoadingCard(false);
    }
  }

  async function fetchCategories() {
    setCategoriesLoading(true);

    try {
      const response = await api.get('/financial/categories', {
        params: {
          type: 'EXPENSE'
        }
      });
      setCategories(
        (response.data || []).map((category: any) => ({
          id: category.id,
          name: category.name,
          color: category.color,
          icon: category.icon,
          isDefault: category.isDefault,
          parentId: category.parentId
        }))
      );
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar categorias', 'error');
    } finally {
      setCategoriesLoading(false);
    }
  }

  async function fetchInvoices(options: { preserveCurrentOnError?: boolean } = {}) {
    setInvoicesLoading(true);

    try {
      const response = await api.get(`/financial/credit-cards/${accountId}/invoices`);
      setInvoices(response.data || []);
    } catch (error: any) {
      if (!options.preserveCurrentOnError) {
        setInvoices([]);
      }
      addToast(error.response?.data?.error || 'Erro ao carregar referencias de fatura', 'error');
    } finally {
      setInvoicesLoading(false);
    }
  }

  async function fetchTargetInvoiceDetail(invoice: TargetInvoiceOption) {
    if (selectedTargetInvoiceKeyRef.current !== invoice.key) {
      return;
    }

    const requestId = targetInvoiceDetailRequestIdRef.current + 1;
    targetInvoiceDetailRequestIdRef.current = requestId;
    const canLoadProjected = invoice.isProjected && Boolean(invoice.projectionKey);
    const canLoadReal = invoice.invoiceId !== null;

    if (!canLoadProjected && !canLoadReal) {
      if (targetInvoiceDetailRequestIdRef.current === requestId) {
        setTargetInvoiceDetail(null);
        setTargetInvoiceDetailLoading(false);
        setTargetInvoiceDetailError(null);
      }
      return;
    }

    setTargetInvoiceDetailError(null);
    setTargetInvoiceDetailLoading(true);

    try {
      const response = canLoadProjected
        ? await api.get(
            `/financial/credit-cards/${accountId}/invoices/projected/${invoice.projectionKey}`
          )
        : await api.get(`/financial/credit-card-invoices/${invoice.invoiceId}`);
      if (
        targetInvoiceDetailRequestIdRef.current === requestId &&
        selectedTargetInvoiceKeyRef.current === invoice.key
      ) {
        setTargetInvoiceDetail(response.data);
      }
    } catch (error: any) {
      if (
        targetInvoiceDetailRequestIdRef.current === requestId &&
        selectedTargetInvoiceKeyRef.current === invoice.key
      ) {
        setTargetInvoiceDetail(null);
        const message =
          error.response?.data?.error || 'Erro ao carregar itens da fatura selecionada';
        setTargetInvoiceDetailError(message);
        addToast(
          message,
          'error'
        );
      }
    } finally {
      if (
        targetInvoiceDetailRequestIdRef.current === requestId &&
        selectedTargetInvoiceKeyRef.current === invoice.key
      ) {
        setTargetInvoiceDetailLoading(false);
      }
    }
  }

  function applyWorkspace(
    workspace: ReconciliationWorkspace,
    options: { resetTransient?: boolean } = {}
  ) {
    const nextPreview = workspace.preview;

    sessionRequestIdRef.current += 1;
    valueAnalysisRequestIdRef.current += 1;
    fileReadRequestIdRef.current += 1;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setSessionLoading(false);
    setValueAnalysis(null);
    setValueAnalysisLoading(false);
    setValueAnalysisError(null);
    setSession(workspace.session);
    setSessionProgress(workspace.progress);
    setPreview(nextPreview);
    if (nextPreview) {
      setShowSource(false);
      setProvisionalItemKeys([]);
      setBillKey('');
    }
    setCommitResult(workspace.commitResult || null);
    setFileName(workspace.session?.fileName || nextPreview?.statement.fileName || null);
    setFileBase64('');
    setFileSourceType(null);

    if (!nextPreview) {
      setLocalSystemSelections({});
      setCreditItemId(null);
      setDraftEdits({});
      setSelectedItemIds([]);
      setFocusedPreviewItemId(null);
      return;
    }

    const nextItemsById = new Map(nextPreview.items.map((item) => [item.id, item]));
    if (session && workspace.session?.id === session.id && workspace.session.fileHash === session.fileHash) {
      setLocalSystemSelections(current => Object.fromEntries(Object.entries(current).filter(([id]) => {
        const nextItem = nextItemsById.get(id);
        return nextItem && getItemResolution(nextItem) === 'PENDING';
      })));
      setDraftEdits((current) => Object.fromEntries(
        Object.entries(current).filter(([itemId]) => nextItemsById.has(itemId))
      ));
    } else {
      setLocalSystemSelections({});
      setCreditItemId(null);
      setDraftEdits({});
    }
    if (options.resetTransient) {
      setStatusFilter('ALL');
      setReconciliationViewMode('DETAILED');
      setFocusedPreviewItemId(null);
      setReconciliationMobilePanel('FILE');
      setSelectedItemIds([]);
      return;
    }

    setSelectedItemIds((current) =>
      current.filter((itemId) => {
        const item = nextItemsById.get(itemId);
        return Boolean(item && isManuallyImportable(item));
      })
    );
  }

  function clearWorkspace() {
    sessionRequestIdRef.current += 1;
    valueAnalysisRequestIdRef.current += 1;
    fileReadRequestIdRef.current += 1;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setSessionLoading(false);
    setValueAnalysis(null);
    setValueAnalysisLoading(false);
    setValueAnalysisError(null);
    setSession(null);
    setSessionProgress(null);
    setPreview(null);
    setCommitResult(null);
    setFileName(null);
    setFileBase64('');
    setFileSourceType(null);
    setDraftEdits({});
    setSelectedItemIds([]);
    setFocusedPreviewItemId(null);
    setReconciliationViewMode('DETAILED');
    setLocalSystemSelections({});
  }

  function changeReconciliationViewMode(nextMode: ReconciliationViewMode) {
    if (nextMode === reconciliationViewMode) {
      return;
    }

    if (nextMode === 'SUMMARY') {
      reconciliationListScrollYRef.current = window.scrollY;
    }
    const returningToItems =
      reconciliationViewMode === 'SUMMARY' && nextMode !== 'SUMMARY';
    setReconciliationViewMode(nextMode);

    if (returningToItems) {
      window.requestAnimationFrame(() => {
        const focusedItem = focusedPreviewItemId
          ? comparisonItemRefs.current[focusedPreviewItemId]
          : null;
        if (focusedItem) {
          focusedItem.scrollIntoView({ block: 'center' });
          return;
        }
        if (reconciliationListScrollYRef.current !== null) {
          window.scrollTo({ top: reconciliationListScrollYRef.current });
        }
      });
    }
  }

  async function requestValueAnalysis() {
    if (isOpenFinancePreview) return;
    if (!session || !preview?.valueComparison) {
      setValueAnalysisError('Carregue uma conciliação antes de solicitar o parecer da IA.');
      return;
    }

    const requestId = valueAnalysisRequestIdRef.current + 1;
    valueAnalysisRequestIdRef.current = requestId;
    setValueAnalysisLoading(true);
    setValueAnalysisError(null);

    try {
      const response = await api.post(
        `/financial/credit-cards/${accountId}/reconciliation/sessions/${session.id}/value-analysis`,
        { expectedRevision: session.revision }
      );
      if (valueAnalysisRequestIdRef.current !== requestId) {
        return;
      }
      const result = response.data as ReconciliationValueAnalysisResponse;
      if (result.sessionId !== session.id || result.revision !== session.revision) {
        setValueAnalysisError('A conciliação mudou durante a análise. Solicite um novo parecer.');
        return;
      }
      setValueAnalysis(result);
    } catch (error: any) {
      if (valueAnalysisRequestIdRef.current !== requestId) {
        return;
      }
      setValueAnalysisError(
        error.response?.data?.error || 'Não foi possível consultar a IA agora.'
      );
      if (error.response?.data?.code === 'REVISION_CONFLICT' && selectedTargetInvoice) {
        await fetchReconciliationSession(selectedTargetInvoice);
      }
    } finally {
      if (valueAnalysisRequestIdRef.current === requestId) {
        setValueAnalysisLoading(false);
      }
    }
  }

  async function fetchReconciliationSession(invoice: TargetInvoiceOption) {
    const requestId = sessionRequestIdRef.current + 1;
    sessionRequestIdRef.current = requestId;
    setSessionLoading(true);
    setSessionReadyTargetKey('');

    try {
      const response = await api.get(
        `/financial/credit-cards/${accountId}/reconciliation/sessions/${invoice.referenceYear}/${invoice.referenceMonth}`
      );

      if (
        sessionRequestIdRef.current !== requestId ||
        selectedTargetInvoiceKeyRef.current !== invoice.key
      ) {
        return;
      }

      const workspace = response.data as ReconciliationWorkspace;
      if (!workspace?.session || !workspace.preview) {
        clearWorkspace();
        setSessionReadyTargetKey(`${accountId}:${invoice.key}`);
        return;
      }

      applyWorkspace(workspace, { resetTransient: true });
      setSessionReadyTargetKey(`${accountId}:${invoice.key}`);
    } catch (error: any) {
      if (
        sessionRequestIdRef.current !== requestId ||
        selectedTargetInvoiceKeyRef.current !== invoice.key
      ) {
        return;
      }

      clearWorkspace();
      if (error.response?.status !== 404 && error.response) {
        addToast(
          error.response?.data?.error || 'Erro ao carregar o andamento da conciliacao',
          'error'
        );
      }
      setSessionReadyTargetKey(`${accountId}:${invoice.key}`);
    } finally {
      if (sessionRequestIdRef.current === requestId) {
        setSessionLoading(false);
      }
    }
  }

  async function runPreview() {
    if (bankData && !hasMatchingBill && !startingProvisional) {
      addToast('Selecione a fatura do Open Finance para o mesmo mês de vencimento.', 'error');
      return;
    }

    if (!bankData && (!fileBase64 || !fileName || !fileSourceType)) {
      addToast(sourceConfig?.analyzeFileMessage || 'Selecione a fatura antes de analisar', 'error');
      return;
    }

    if (!bankData && !reconciliationSourceType) {
      addToast('Cartao sem fonte de conciliacao suportada', 'error');
      return;
    }

    if (!selectedTargetInvoice) {
      addToast('Selecione a fatura-alvo antes de analisar', 'error');
      return;
    }

    if (bankData && isProvisional) {
      addToast('Use Atualizar fatura para manter as decisões da provisória.', 'error');
      return;
    }

    if (!sessionTargetReady) {
      addToast('Aguarde o carregamento do andamento desta referencia', 'error');
      return;
    }

    const requestId = previewRequestIdRef.current + 1;
    previewRequestIdRef.current = requestId;
    const targetInvoiceKey = selectedTargetInvoice.key;
    setPreviewLoading(true);
    setSessionActionLoading('START');

    try {
      const start = (
        replace = false,
        expectedSessionId?: number,
        expectedRevision?: number
      ) =>
        api.post(`/financial/credit-cards/${accountId}/reconciliation/sessions`, {
          ...(bankData
            ? { sourceType: 'OPEN_FINANCE', ...(startingProvisional ? { provisionalItemKeys } : { billKey }) }
            : { sourceType: fileSourceType, fileBase64, fileName }),
          targetReferenceYear: selectedTargetInvoice.referenceYear,
          targetReferenceMonth: selectedTargetInvoice.referenceMonth,
          ...(replace ? { replace: true, expectedSessionId, expectedRevision } : {})
        });

      let response;
      try {
        response = await start();
      } catch (error: any) {
        if (error.response?.data?.code !== 'SESSION_FILE_CONFLICT') {
          throw error;
        }

        const expectedSessionId =
          error.response?.data?.currentSessionId ?? session?.id;
        const expectedRevision =
          error.response?.data?.currentRevision ?? session?.revision;
        if (!expectedSessionId || expectedRevision === undefined) {
          await fetchReconciliationSession(selectedTargetInvoice);
          throw new Error('A conciliacao mudou. Atualize a tela e tente novamente.');
        }

        confirmation.confirm(
          {
            title: bankData || isOpenFinancePreview ? 'Substituir origem da conciliação?' : 'Substituir arquivo da conciliação?',
            message: 'A substituição reinicia a revisão e remove as decisões da conciliação. Os lançamentos financeiros permanecem no Cash. Para preservar as decisões na mesma origem, cancele e escolha “Atualizar fatura” na conciliação em andamento.',
            confirmText: 'Substituir e reiniciar',
            cancelText: 'Cancelar',
            type: 'danger'
          },
          async () => {
            setPreviewLoading(true);
            setSessionActionLoading('START');

            try {
              const replacementResponse = await start(
                true,
                expectedSessionId,
                expectedRevision
              );

              if (
                previewRequestIdRef.current !== requestId ||
                selectedTargetInvoiceKeyRef.current !== targetInvoiceKey
              ) {
                return;
              }

              applyWorkspace(replacementResponse.data as ReconciliationWorkspace, {
                resetTransient: true
              });
              await fetchTargetInvoiceDetail(selectedTargetInvoice);
            } catch (replacementError: any) {
              if (
                previewRequestIdRef.current === requestId &&
                selectedTargetInvoiceKeyRef.current === targetInvoiceKey
              ) {
                addToast(
                  replacementError.response?.data?.error || 'Erro ao substituir a conciliação',
                  'error'
                );
                if (replacementError.response?.data?.code === 'REVISION_CONFLICT') {
                  await fetchReconciliationSession(selectedTargetInvoice);
                  return;
                }
                throw replacementError;
              }
            } finally {
              if (previewRequestIdRef.current === requestId) {
                setPreviewLoading(false);
                setSessionActionLoading(null);
              }
            }
          },
          () => {
            if (fileInputRef.current) {
              fileInputRef.current.value = '';
            }
            setFileName(session?.fileName || null);
            setFileBase64('');
            setFileSourceType(null);
          }
        );
        return;
      }

      if (
        previewRequestIdRef.current !== requestId ||
        selectedTargetInvoiceKeyRef.current !== targetInvoiceKey
      ) {
        return;
      }

      applyWorkspace(response.data as ReconciliationWorkspace, { resetTransient: true });
      await fetchTargetInvoiceDetail(selectedTargetInvoice);
    } catch (error: any) {
      if (
        previewRequestIdRef.current === requestId &&
        selectedTargetInvoiceKeyRef.current === targetInvoiceKey
      ) {
        addToast(error.response?.data?.error || 'Erro ao analisar fatura', 'error');
        if (error.response?.data?.code === 'REVISION_CONFLICT') {
          await fetchReconciliationSession(selectedTargetInvoice);
        }
      }
    } finally {
      if (previewRequestIdRef.current === requestId) {
        setPreviewLoading(false);
        setSessionActionLoading(null);
      }
    }
  }

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const nextFile = event.target.files?.[0];

    if (!nextFile) {
      return;
    }

    const nextSourceType = reconciliationSourceType === 'NUBANK_CSV' && isOfxStatementFile(nextFile)
      ? 'NUBANK_OFX'
      : reconciliationSourceType;
    const isValidFile = nextSourceType === 'CAIXA_PDF'
      ? isPdfOrTxtStatementFile(nextFile)
      : nextSourceType === 'NUBANK_OFX'
        ? isOfxStatementFile(nextFile)
        : isCsvStatementFile(nextFile);
    if (!isValidFile) {
      addToast(sourceConfig?.invalidFileMessage || 'Selecione um arquivo suportado', 'error');
      event.target.value = '';
      return;
    }

    const fileReadRequestId = fileReadRequestIdRef.current + 1;
    fileReadRequestIdRef.current = fileReadRequestId;
    previewRequestIdRef.current += 1;
    setPreviewLoading(false);
    setFileName(nextFile.name);
    setFileBase64('');
    setFileSourceType(null);
    setCommitResult(null);
    if (!session) {
      setPreview(null);
      setDraftEdits({});
      setSelectedItemIds([]);
      setFocusedPreviewItemId(null);
      setReconciliationMobilePanel('FILE');
    }

    try {
      const nextFileBase64 = await readFileAsDataUrl(nextFile);

      if (fileReadRequestIdRef.current !== fileReadRequestId) {
        return;
      }

      setFileBase64(nextFileBase64);
      setFileSourceType(nextSourceType);
    } catch (error: any) {
      if (fileReadRequestIdRef.current === fileReadRequestId) {
        setFileName(session?.fileName || null);
        setFileBase64('');
        setFileSourceType(null);
        addToast(error.message || 'Erro ao ler arquivo', 'error');
      }
    }
  }

  function transitionToTargetInvoice(nextTargetInvoiceKey: string) {
    if (nextTargetInvoiceKey === selectedTargetInvoiceKey) {
      return;
    }

    selectedTargetInvoiceKeyRef.current = nextTargetInvoiceKey;
    setSessionActionLoading(current => current === 'REFRESH' ? null : current);
    previewRequestIdRef.current += 1;
    sessionRequestIdRef.current += 1;
    targetInvoiceDetailRequestIdRef.current += 1;
    fileReadRequestIdRef.current += 1;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setPreviewLoading(false);
    setSessionLoading(false);
    setSessionReadyTargetKey('');
    setSelectedTargetInvoiceKey(nextTargetInvoiceKey);
    setTargetInvoiceDetail(null);
    setTargetInvoiceDetailLoading(false);
    setTargetInvoiceDetailError(null);
    setSession(null);
    setSessionProgress(null);
    setFileName(null);
    setFileBase64('');
    setFileSourceType(null);
    setPreview(null);
    setCommitResult(null);
    setDraftEdits({});
    setSelectedItemIds([]);
    setFocusedPreviewItemId(null);
    setLocalSystemSelections({});
    setReconciliationMobilePanel('FILE');
  }

  function handleTargetInvoiceChange(nextTargetInvoiceKey: string) {
    setBillKey('');
    transitionToTargetInvoice(nextTargetInvoiceKey);
  }

  function handleBankData(data: OpenFinanceBills | null) {
    fileReadRequestIdRef.current += 1;
    if (fileInputRef.current) fileInputRef.current.value = '';
    setFileName(null);
    setFileBase64('');
    setFileSourceType(null);
    setBillKey('');
    setProvisionalItemKeys([]);
    setBankData(data);
  }

  function selectBankBill(bill: OpenFinanceBill | undefined) {
    const target = bill && bankTargets.get(bill.key);
    setProvisionalItemKeys([]);
    setBillKey(target && bill ? bill.key : '');
    if (target) transitionToTargetInvoice(target.key);
  }

  function handleLocalSystemSelectionChange(itemId: string, transactionKey: string) {
    setLocalSystemSelections((current) => {
      if (!transactionKey) {
        if (!(itemId in current)) {
          return current;
        }

        const next = { ...current };
        delete next[itemId];
        return next;
      }

      if (current[itemId] === transactionKey) {
        return current;
      }

      return {
        ...current,
        [itemId]: transactionKey
      };
    });
  }

  function handlePreviewItemFocus(itemId: string) {
    if (focusedPreviewItemId === itemId) {
      setFocusedPreviewItemId(null);
      return;
    }

    setFocusedPreviewItemId(itemId);

    const matchResolution = previewItemSystemMatchResolutions.get(itemId);
    const hasPossibleMatch = Boolean(
      matchResolution &&
        (matchResolution.rowIds.size > 0 ||
          matchResolution.outsideTargetCount > 0 ||
          matchResolution.unresolvedCount > 0)
    );
    setReconciliationMobilePanel(hasPossibleMatch ? 'ZENIT' : 'FILE');
  }

  function handleToggleSelection(itemId: string, checked: boolean) {
    setSelectedItemIds((current) => {
      if (checked) {
        return current.includes(itemId) ? current : [...current, itemId];
      }

      return current.filter((value) => value !== itemId);
    });
  }

  function handleToggleAllSelection() {
    setSelectedItemIds(allSelectableItemsSelected ? [] : selectableItemIds);
  }

  function handleExportPreviewCsv() {
    if (!preview) {
      addToast('Analise a fatura antes de exportar a previa', 'error');
      return;
    }

    try {
      const csv = buildCreditCardReconciliationCsv({
        cardName: card?.name || 'Cartao',
        sourceLabel: preview.statement.sourceType === 'OPEN_FINANCE'
          ? isProvisional ? 'Open Finance · Provisória (total parcial)' : 'Open Finance'
          : RECONCILIATION_SOURCE_CONFIG[preview.statement.sourceType].sourceLabel,
        statusFilterLabel: statusFilter === 'ALL' ? 'Todos' : getStatusLabel(statusFilter),
        fileName,
        preview: {
          ...preview,
          summary: {
            ...preview.summary,
            okCount: displayedStatusCounts.OK,
            similarCount: displayedStatusCounts.SIMILAR,
            pendingCount: displayedStatusCounts.PENDING,
            notImportableCount: displayedStatusCounts.NOT_IMPORTABLE,
            importableCount: selectableItems.length,
            importableAmount: selectableAmount
          }
        },
        items: filteredItems,
        itemDrafts,
        selectedItemIds,
        categories,
        targetInvoice: selectedTargetInvoice
      });
      const referenceMonth = String(preview.statement.referenceMonth).padStart(2, '0');
      const filterSuffix = statusFilter === 'ALL' ? 'todos' : statusFilter.toLowerCase();

      downloadCsvFile(
        `previa-conciliacao-${accountId}-${preview.statement.referenceYear}-${referenceMonth}-${filterSuffix}.csv`,
        csv
      );
      addToast('CSV da previa exportado com sucesso', 'success');
    } catch (error) {
      addToast('Erro ao exportar CSV da previa', 'error');
    }
  }

  function editItemDraft(itemId: string, changes: Partial<ReconciliationItemDraft>) {
    setDraftEdits((current) => ({
      ...current,
      [itemId]: { ...current[itemId], ...changes }
    }));
  }

  async function fetchDescriptionSuggestions(query: string): Promise<AutocompleteSuggestion[]> {
    if (query.trim().length < 3) {
      return [];
    }

    try {
      const response = await api.get('/financial/transactions/autocomplete', {
        params: {
          q: query,
          type: 'EXPENSE'
        }
      });

      return response.data.suggestions || [];
    } catch (error) {
      console.error('Error fetching reconciliation description suggestions:', error);
      return [];
    }
  }

  function handleDraftSuggestionSelect(itemId: string, suggestion: AutocompleteSuggestion) {
    const nextCategoryId = suggestion.categoryId ? String(suggestion.categoryId) : '';
    const hasKnownCategory = nextCategoryId
      ? categories.some((category) => String(category.id) === nextCategoryId)
      : false;

    editItemDraft(itemId, {
      description: suggestion.description,
      ...(hasKnownCategory ? { categoryId: nextCategoryId } : {})
    });
  }

  function buildCommitPayload(
    itemIds: string[],
    action: ReconciliationCommitAction = 'IMPORT'
  ): ReconciliationCommitSelection[] {
    if (!preview) {
      return [];
    }

    return itemIds.map((itemId) => {
      const item = preview.items.find((entry) => entry.id === itemId);

      if (!item) {
        throw new Error('Item selecionado nao foi localizado na previa');
      }

      if (action === 'LINK_FIXED') {
        return {
          itemId,
          action: 'LINK_FIXED'
        };
      }

      const draft = itemDrafts[item.id];
      const description = draft.description.trim();
      if (!description) {
        throw new Error(`Informe a descricao a lancar do item ${item.sequence}`);
      }

      if (!draft.categoryId) {
        throw new Error(`Selecione a categoria do item ${item.sequence}`);
      }

      return {
        itemId,
        action: 'IMPORT',
        description,
        categoryId: Number(draft.categoryId)
      };
    });
  }

  async function commitItems(
    itemIds: string[],
    action: ReconciliationCommitAction = 'IMPORT',
    selectionOverride?: ReconciliationCommitSelection[]
  ) {
    if (!preview || !session || !selectedTargetInvoice) {
      addToast('Analise a fatura antes de processar os itens', 'error');
      return;
    }

    if (!sessionTargetReady) {
      addToast('Aguarde o carregamento do andamento desta referencia', 'error');
      return;
    }

    if (session.status === 'COMPLETED') {
      addToast('Reabra a conciliacao antes de alterar os itens', 'error');
      return;
    }

    if (sessionActionLoading !== null) {
      return;
    }

    if (itemIds.length === 0) {
      addToast('Selecione ao menos um item para processar', 'error');
      return;
    }

    let selectedItems: ReconciliationCommitSelection[] = [];
    try {
      selectedItems = selectionOverride || buildCommitPayload(itemIds, action);
      const byId = new Map(preview.items.map(item => [item.id, item]));
      for (const selection of selectedItems) {
        const item = byId.get(selection.itemId);
        const fixedId = selection.action === 'LINK_FIXED' ? selection.fixedTransactionId : undefined;
        if (!item || isImportBlocked(item, fixedId)) {
          throw new Error('Confira as compras indisponíveis ou já conciliadas antes de importar.');
        }
      }
    } catch (error: any) {
      addToast(error.message || 'Revise os dados selecionados antes de continuar', 'error');
      return;
    }

    const isSingleItemCommit = itemIds.length === 1;

    if (isSingleItemCommit) {
      if (batchCommitInFlightRef.current || commitInFlightItemIdsRef.current.size > 0) {
        return;
      }

      commitInFlightItemIdsRef.current.add(itemIds[0]!);
      setCommittingItemIds((current) => Array.from(new Set([...current, ...itemIds])));
    } else {
      if (batchCommitInFlightRef.current || commitInFlightItemIdsRef.current.size > 0) {
        return;
      }

      batchCommitInFlightRef.current = true;
      setCommitLoading(true);
    }

    try {
      const response = await api.post(
        `/financial/credit-cards/${accountId}/reconciliation/sessions/${session.id}/commit`,
        {
          expectedRevision: session.revision,
          selectedItems
        }
      );

      const workspace = response.data as ReconciliationWorkspace;
      const nextCommitResult = workspace.commitResult;
      applyWorkspace(workspace);

      if (!nextCommitResult) {
        addToast(
          'O processamento terminou sem o resultado detalhado. Atualize a conciliacao antes de continuar.',
          'error'
        );
      } else if (isSingleItemCommit) {
        const itemResult = nextCommitResult.results.find(
          (result) => result.itemId === itemIds[0]
        );

        if (!itemResult) {
          addToast('O backend nao informou o resultado deste item', 'error');
        } else {
          const successful = isSuccessfulCommitResult(itemResult, workspace.preview);
          const progress = workspace.preview?.items.find(item => item.id === itemResult.itemId)?.progress;
          const data = progress?.resolutionData;
          const selection = selectedItems[0];
          if (successful && selection?.keepCashAmount &&
              (progress?.resolution !== 'LINKED_FIXED' || data?.mode !== 'MATERIALIZED_FIXED' ||
               data.transactionId !== selection.fixedTransactionId ||
               Number(data.keptCashAmount) !== Number(selection.keepCashAmount))) {
            addToast('Não foi possível confirmar se o valor do Cash foi mantido. Atualize a página e confira o lançamento.', 'error');
          } else if (successful && selection?.applyStatementAmount &&
              (data?.mode !== 'MATERIALIZED_FIXED' || typeof data.transactionId !== 'number')) {
            addToast('O vínculo foi salvo, mas a aplicação do valor do extrato ainda está pendente. Recarregue a página e confira a ocorrência.', 'error');
          } else {
            addToast(itemResult.message, successful ? 'success' : 'error');
          }
        }
      } else {
        const unresolvedDuplicateCount = nextCommitResult.results.filter(
          (result) =>
            result.status === 'SKIPPED_DUPLICATE' &&
            !isSuccessfulCommitResult(result, workspace.preview)
        ).length;
        const idempotentFixedCount = nextCommitResult.results.filter(
          (result) =>
            result.status === 'SKIPPED_DUPLICATE' &&
            isSuccessfulCommitResult(result, workspace.preview)
        ).length;

        if (nextCommitResult.summary.failedCount > 0 || unresolvedDuplicateCount > 0) {
          addToast(
            `Processamento concluido com ${nextCommitResult.summary.failedCount} falha(s) e ${unresolvedDuplicateCount} duplicidade(s) pendente(s). Revise o resultado por item.`,
            'error'
          );
        } else {
          addToast(
            `${nextCommitResult.summary.createdCount} lancamento(s) criado(s) e ${nextCommitResult.summary.linkedFixedCount + idempotentFixedCount} vinculo(s) com fixa salvo(s).`,
            'success'
          );
        }
      }
      await fetchInvoices({ preserveCurrentOnError: true });
      return true;
    } catch (error: any) {
      addToast(
        error.response?.data?.error ||
          (action === 'LINK_FIXED'
            ? 'Erro ao vincular item a fixa recorrente'
            : action === 'IMPORT_CREDIT'
              ? 'Erro ao lançar crédito'
              : 'Erro ao importar lancamentos'),
        'error'
      );
      if (error.response?.data?.code === 'REVISION_CONFLICT') {
        await fetchReconciliationSession(selectedTargetInvoice);
      }
      return false;
    } finally {
      if (isSingleItemCommit) {
        itemIds.forEach((itemId) => commitInFlightItemIdsRef.current.delete(itemId));
        setCommittingItemIds((current) =>
          current.filter((currentItemId) => !itemIds.includes(currentItemId))
        );
      } else {
        batchCommitInFlightRef.current = false;
        setCommitLoading(false);
      }
    }
  }

  async function handleCreditSubmit(payload: CreditCardCreditPayload) {
    if (!creditItem) return;

    const committed = await commitItems(
      [creditItem.id],
      'IMPORT_CREDIT',
      [{
        itemId: creditItem.id,
        action: 'IMPORT_CREDIT',
        description: payload.description,
        categoryId: payload.categoryId,
        creditKind: payload.creditKind,
        refundOfTransactionId: payload.refundOfTransactionId
      }]
    );

    if (committed) {
      setCreditItemId(null);
    }
  }

  async function updateItemDecision(
    itemId: string,
    decision: ReconciliationItemDecision,
    transactionIds?: number[],
    previousDecisionToken?: string
  ) {
    if (!session || !selectedTargetInvoice) {
      addToast('Carregue uma conciliacao antes de salvar a decisao', 'error');
      return;
    }

    if (!sessionTargetReady) {
      addToast('Aguarde o carregamento do andamento desta referencia', 'error');
      return;
    }

    if (session.status === 'COMPLETED') {
      addToast('Reabra a conciliacao antes de alterar os itens', 'error');
      return;
    }

    if (decision === 'CONFIRM_EXISTING' && !transactionIds?.length) {
      addToast('Selecione um lancamento existente do Zenit para confirmar', 'error');
      return;
    }

    const targetItem = preview?.items.find(item => item.id === itemId);
    if (decision === 'CONFIRM_EXISTING' && (!targetItem || isConfirmationBlocked(targetItem))) return;
    const previous = targetItem?.previousDecision;
    if (decision === 'TRANSFER_PREVIOUS' && (!previous?.canTransfer || !previousDecisionToken ||
        !(previous.choices?.length
          ? previous.choices.some(option => option.token === previousDecisionToken)
          : previous.token === previousDecisionToken))) return;
    if (decision === 'REVIEW_DISTINCT' && (!previous?.allowDistinct || !previousDecisionToken ||
        previous.token !== previousDecisionToken)) return;

    if (
      decisionItemIds.length > 0 ||
      commitLoading ||
      hasPendingSingleCommit ||
      sessionActionLoading !== null
    ) {
      return;
    }

    const persistDecision = async (keepConfirmationOpenOnError = false) => {
      setDecisionItemIds((current) => Array.from(new Set([...current, itemId])));
      try {
        const response = await api.post(
          `/financial/credit-cards/${accountId}/reconciliation/sessions/${session.id}/items/${encodeURIComponent(itemId)}/decision`,
          {
            expectedRevision: session.revision,
            decision,
            ...(previousDecisionToken ? { previousDecisionToken } : {}),
            ...(transactionIds?.length ? { transactionIds } : {})
          }
        );
        applyWorkspace(response.data as ReconciliationWorkspace);

        if (decision === 'CONFIRM_EXISTING') {
          addToast('Correspondencia existente confirmada e andamento salvo', 'success');
        } else if (decision === 'TRANSFER_PREVIOUS') {
          addToast('Decisão transferida. Os lançamentos financeiros foram preservados.', 'success');
        } else if (decision === 'REVIEW_DISTINCT') {
          addToast('Compra separada para revisão. Nenhum lançamento foi importado.', 'success');
        } else if (decision === 'IGNORE') {
          addToast('Item ignorado e andamento salvo', 'success');
        } else if (decision === 'UNCONFIRM_EXISTING') {
          addToast(
            'Vínculo removido da conciliação. O lançamento financeiro não foi alterado.',
            'success'
          );
        } else if (decision === 'UNLINK_FIXED') {
          addToast(
            'Vínculo removido. Os lançamentos da fatura e a recorrência foram preservados.',
            'success'
          );
        } else {
          addToast('Item voltou para conferencia', 'success');
        }
      } catch (error: any) {
        addToast(error.response?.data?.error || 'Erro ao salvar a decisao do item', 'error');
        if (error.response?.data?.code === 'REVISION_CONFLICT' ||
            (previousDecisionToken && error.response?.status === 409)) {
          await fetchReconciliationSession(selectedTargetInvoice);
          return;
        }
        if (keepConfirmationOpenOnError) {
          throw error;
        }
      } finally {
        setDecisionItemIds((current) => current.filter((currentId) => currentId !== itemId));
      }
    };

    if (decision === 'UNCONFIRM_EXISTING') {
      confirmation.confirm(
        {
          title: 'Remover vínculo com o lançamento?',
          message:
            'Apenas a confirmação desta conciliação será removida. O lançamento financeiro existente não será alterado.',
          confirmText: 'Remover vínculo',
          cancelText: 'Cancelar',
          type: 'warning'
        },
        () => persistDecision(true)
      );
      return;
    }

    if (decision === 'UNLINK_FIXED') {
      confirmation.confirm(
        {
          title: 'Remover vínculo com a transação fixa?',
          message:
            'O item voltará a ficar pendente. A recorrência e os lançamentos existentes serão preservados.',
          confirmText: 'Remover vínculo',
          cancelText: 'Cancelar',
          type: 'warning'
        },
        () => persistDecision(true)
      );
      return;
    }

    await persistDecision();
  }

  async function updateSessionStatus(status: ReconciliationSessionStatus) {
    if (!session || !selectedTargetInvoice || (status === 'COMPLETED' && isProvisional)) {
      return;
    }

    if (!sessionTargetReady) {
      addToast('Aguarde o carregamento do andamento desta referencia', 'error');
      return;
    }

    setSessionActionLoading('STATUS');
    try {
      const response = await api.post(
        `/financial/credit-cards/${accountId}/reconciliation/sessions/${session.id}/status`,
        { expectedRevision: session.revision, status }
      );
      applyWorkspace(response.data as ReconciliationWorkspace);
      addToast(
        status === 'COMPLETED'
          ? 'Conciliacao concluida com sucesso'
          : 'Conciliacao reaberta para ajustes',
        'success'
      );
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao atualizar a conciliacao', 'error');
      if (error.response?.data?.code === 'REVISION_CONFLICT') {
        await fetchReconciliationSession(selectedTargetInvoice);
      }
    } finally {
      setSessionActionLoading(null);
    }
  }

  function resetSession() {
    if (!session || !selectedTargetInvoice) {
      return;
    }

    if (!sessionTargetReady) {
      addToast('Aguarde o carregamento do andamento desta referencia', 'error');
      return;
    }

    confirmation.confirm(
      {
        title: 'Reiniciar conciliação?',
        message: isOpenFinancePreview
          ? 'A prévia do Open Finance e as decisões de revisão serão removidas. Os lançamentos e os vínculos já efetivados serão preservados.'
          : 'O arquivo salvo e os checkpoints de andamento serão removidos. Os lançamentos financeiros já criados e os vínculos com transações fixas já efetivados serão preservados.',
        confirmText: 'Reiniciar conciliação',
        cancelText: 'Cancelar',
        type: 'danger'
      },
      async () => {
        setSessionActionLoading('RESET');
        try {
          await api.post(
            `/financial/credit-cards/${accountId}/reconciliation/sessions/${session.id}/reset`,
            { expectedRevision: session.revision, confirmed: true }
          );
          clearWorkspace();
          addToast('Conciliacao reiniciada', 'success');
        } catch (error: any) {
          addToast(error.response?.data?.error || 'Erro ao reiniciar a conciliacao', 'error');
          if (error.response?.data?.code === 'REVISION_CONFLICT') {
            await fetchReconciliationSession(selectedTargetInvoice);
            return;
          }
          throw error;
        } finally {
          setSessionActionLoading(null);
        }
      }
    );
  }

  function canSelectFixedOccurrence(item: ReconciliationPreviewItem, transaction: ReconciliationInvoiceSystemTransaction) {
    const target = fixedOccurrenceTarget(transaction, targetReference);
    if (isConfirmationBlocked(item) || isImportBlocked(item, transaction.id) || !isPurchaseForFixedLink(item) ||
        getItemResolution(item) !== 'PENDING' || !target ||
        (fixedRowsByOccurrence.has(target.occurrenceKey) && fixedRowsByOccurrence.get(target.occurrenceKey) !== transaction)) return false;
    const key = getSystemInvoiceTransactionKey(transaction);
    return !linkedFixedKeys.has(key) && !identityCollisionRowIds.has(key) &&
      (transaction.id == null || !resolvedSystemTransactionIds.has(transaction.id)) &&
      !Object.entries(localSystemSelections).some(([id, selection]) => id !== item.id && selection === key);
  }

  function indicatedFixedRow(item: ReconciliationPreviewItem) {
    const selectedKey = localSystemSelections[item.id];
    if (selectedKey) return targetInvoiceTransactionsByKey.get(selectedKey);
    if (item.previousDecision?.retryFixedTransactionId) {
      return targetInvoiceTransactionsByKey.get(`transaction:${item.previousDecision.retryFixedTransactionId}`);
    }
    const match = item.matchedTransactions.length === 1 ? item.matchedTransactions[0] : null;
    if (!selectedTargetInvoice || !match?.fixedTemplateId ||
        match.invoiceReference !== formatReference(selectedTargetInvoice.referenceMonth, selectedTargetInvoice.referenceYear)) return null;
    if (match.matchSource === 'TRANSACTION' && match.id != null) return targetInvoiceTransactionsByKey.get(`transaction:${match.id}`);
    if (match.occurrenceKey && fixedRowsByOccurrence.has(match.occurrenceKey)) return fixedRowsByOccurrence.get(match.occurrenceKey);
    // Historical invoices can omit projections from their detail while the session
    // still supplies an identified projection for that exact invoice.
    return match.matchSource === 'PROJECTED_FIXED' ? { ...match, isFixedProjection: true } : null;
  }

  function renderTransferAction(item: ReconciliationPreviewItem) {
    const previous = item.previousDecision;
    if (!previous || !(previous.canTransfer || previous.allowDistinct) ||
        (!previous.token && !previous.choices?.length) || getItemResolution(item) !== 'PENDING' || sessionCompleted ||
        item.openFinance?.unavailable) return null;
    return (
      <TransferPreviousDecision key={`${session?.id}:${session?.revision}:${item.id}`}
        previous={previous}
        onTransfer={token => void updateItemDecision(item.id, 'TRANSFER_PREVIOUS', undefined, token)}
        onDistinct={token => void updateItemDecision(item.id, 'REVIEW_DISTINCT', undefined, token)}
        disabled={!sessionTargetReady || sourceBusy || targetInvoiceDetail?.status === 'PAID'} />
    );
  }

  function renderFixedLinkAction(item: ReconciliationPreviewItem) {
    if (getItemResolution(item) !== 'PENDING' || !isPurchaseForFixedLink(item) || !selectedTargetInvoice || sessionCompleted ||
        selectedTargetInvoice.status === 'PAID' || targetInvoiceDetail?.status === 'PAID') return null;
    const row = indicatedFixedRow(item);
    if (!row) return null;
    const target = fixedOccurrenceTarget(row, targetReference);
    if (!target || !canSelectFixedOccurrence(item, row)) return null;
    const actualAmount = formatCurrency(item.amount);
    const currentAmount = formatCurrency(row.amount);
    const label = row.id == null ? `Vincular e lançar ${actualAmount}`
      : currentAmount === actualAmount ? `Vincular lançamento de ${actualAmount}`
      : `Ajustar de ${currentAmount} para ${actualAmount} e vincular`;
    // Send the amount reviewed by the user so a concurrent edit cannot silently change this decision.
    const keepCashAmount = row.id != null && currentAmount !== actualAmount &&
      /^\d{1,13}(?:\.\d{1,2})?$/.test(String(row.amount)) && Number(row.amount) > 0
      ? String(row.amount) : null;
    const saving = committingItemIds.includes(item.id);
    const disabled = !sessionTargetReady || commitLoading || hasPendingSingleCommit || hasDecisionInFlight ||
      sessionActionLoading !== null || targetInvoiceDetailLoading || Boolean(targetInvoiceDetailError);
    return (
      <div className="flex min-w-0 max-w-xs flex-col gap-1.5">
        <Button variant="outline" onClick={() => void commitItems([item.id], 'LINK_FIXED', [
          { itemId: item.id, action: 'LINK_FIXED', applyStatementAmount: true, ...target }
        ])}
          disabled={disabled}>
          {saving && <RefreshCw size={14} className="animate-spin" />}
          {saving ? 'Salvando vínculo...' : label}
        </Button>
        {keepCashAmount && (
          <Button variant="outline" disabled={disabled} onClick={() => void commitItems([item.id], 'LINK_FIXED', [
            { itemId: item.id, action: 'LINK_FIXED', keepCashAmount, ...target }
          ])}>
            Vincular mantendo {currentAmount}
          </Button>
        )}
        <p className="break-words text-xs text-text-muted">
          {keepCashAmount
            ? `Manter o valor do Cash preserva a diferença de ${formatCurrency(Math.abs(Number(item.amount) - Number(keepCashAmount)))} nesta ocorrência de “${row.description}”.`
            : `O valor do extrato se aplica à ocorrência de “${row.description}” nesta fatura.`}
        </p>
      </div>
    );
  }

  function renderExpenseEditor(item: ReconciliationPreviewItem) {
    const draft = itemDrafts[item.id];
    return (
      <ExpenseDraftEditor
        item={item}
        draft={draft}
        categoryName={categoryNames.get(draft.categoryId)}
        categories={categories}
        categoriesLoading={categoriesLoading}
        compact={reconciliationViewMode === 'SIDE_BY_SIDE'}
        disabled={!sessionTargetReady || commitLoading || hasPendingSingleCommit || hasDecisionInFlight || sessionActionLoading !== null || sessionCompleted}
        importing={committingItemIds.includes(item.id)}
        onEdit={(changes) => editItemDraft(item.id, changes)}
        onSelectDescription={(suggestion) => handleDraftSuggestionSelect(item.id, suggestion)}
        fetchDescriptions={fetchDescriptionSuggestions}
        onImport={() => void commitItems([item.id])}
      />
    );
  }

  const filterButtons: Array<{ value: ReconciliationFilter; label: string; count: number }> = [
    { value: 'ALL', label: 'Todos', count: preview?.items.length || 0 },
    { value: 'OK', label: 'OK', count: displayedStatusCounts.OK },
    { value: 'SIMILAR', label: 'Similares', count: displayedStatusCounts.SIMILAR },
    { value: 'PENDING', label: 'Pendentes', count: displayedStatusCounts.PENDING },
    {
      value: 'NOT_IMPORTABLE',
      label: 'Nao importaveis',
      count: displayedStatusCounts.NOT_IMPORTABLE
    }
  ];

  return (
    <DashboardLayout title={card ? `Conciliacao de ${card.name}` : 'Conciliacao de cartao'}>
      <div className="[&>nav]:flex-wrap [&>nav]:gap-y-1 [overflow-wrap:anywhere]">
        <Breadcrumb
          items={[
            { label: 'Dashboard', href: '/' },
            { label: 'Financeiro' },
            { label: 'Cartões e faturas', href: '/financial/credit-cards' },
            { label: card?.name || 'Cartão', href: `/financial/credit-cards/${accountId}/invoices` },
            { label: 'Conciliação' }
          ]}
        />
      </div>

      <div className="mb-6 mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-text">Conciliação de fatura</h1>
          <p className="mt-1 text-sm text-text-muted">
            Compare os lançamentos da fatura com as compras do cartão. Você escolhe o que vincular ou importar.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          {preview && (openFinance.available || isOpenFinancePreview) && (
            <Button variant="outline" onClick={() => setShowSource(!showSource)}
              disabled={sourceBusy || bankLoading} aria-expanded={showSource}>
              {showSource ? 'Voltar à prévia' : 'Escolher outra fatura'}
            </Button>
          )}
          <Link href={`/financial/credit-cards/${accountId}/invoices`}>
            <Button variant="outline" className="flex items-center gap-2">
              <ArrowLeft size={16} />
              Voltar para faturas
            </Button>
          </Link>
        </div>
      </div>

      {loadingCard ? (
        <Card>
          <div className="h-40 animate-pulse rounded bg-elevated" />
        </Card>
      ) : !card ? (
        <Card>
          <div className="py-12 text-center text-text-muted">
            Nao foi possivel localizar o cartao selecionado.
          </div>
        </Card>
      ) : !sourceConfig && !preview && !openFinance.available && !openFinance.error ? (
        <Card>
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <AlertTriangle className="text-tone-amber" size={40} />
            <div className="text-lg font-semibold text-text">
              Conciliação indisponível para este cartão
            </div>
            <p className="max-w-2xl text-sm text-text-muted">
              Não há um formato de arquivo compatível nem acesso ao Open Finance para este cartão.
            </p>
          </div>
        </Card>
      ) : (
        <div className="space-y-6">
          {(!preview || showSource) && (
            <Card className={sessionLoading ? 'hidden' : ''}>
              <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
              <div className="min-w-0 rounded-xl border border-border bg-elevated p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs uppercase tracking-[0.18em] text-text-muted">
                    {openFinance.available ? 'Origem da fatura' : 'Arquivo da fatura'}
                  </span>
                  {sourceConfig && bankData && (
                    <button type="button" className="text-sm font-medium text-accent underline disabled:opacity-60"
                      disabled={bankLoading || sourceBusy} onClick={() => handleBankData(null)}>
                      Usar arquivo
                    </button>
                  )}
                </div>
                <CreditCardOpenFinanceSource
                  accountId={accountId}
                  link={cardLink}
                  available={openFinance.available}
                  loadError={openFinance.error}
                  retry={openFinance.reload}
                  disabled={sourceBusy}
                  loading={bankLoading}
                  setLoading={setBankLoading}
                  data={bankData}
                  billKey={billKey}
                  provisionalItemKeys={provisionalItemKeys}
                  onSelectProvisional={keys => {
                    setBillKey('');
                    setProvisionalItemKeys(keys);
                  }}
                  onLoad={handleBankData}
                  onSelect={selectBankBill}
                  canUse={(bill) => bankTargets.has(bill.key)}
                />
                {sourceConfig && !bankData && (
                <div className="mt-3 rounded-xl border border-dashed border-border-strong bg-elevated px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="rounded-lg border border-accent/30 bg-accent/10 p-2 text-accent">
                      <Upload size={16} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-text">
                        {sourceConfig.selectLabel}
                      </div>
                      {reconciliationSourceType === 'NUBANK_CSV' && (
                        <p className="mt-1 text-xs text-text-muted">{sourceConfig.helperText}</p>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <label
                      className={`relative inline-flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-on-accent transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${
                        fileSelectionDisabled
                          ? 'cursor-not-allowed opacity-60'
                          : 'cursor-pointer hover:bg-accent-hover'
                      }`}
                    >
                      <Upload size={14} />
                      Escolher arquivo
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept={sourceConfig.accept}
                        onChange={handleFileChange}
                        disabled={fileSelectionDisabled}
                        className="sr-only"
                      />
                    </label>
                    <span className="min-w-0 flex-1 truncate text-sm text-text-muted">
                      {(fileBase64 && fileName) || 'Nenhum arquivo escolhido'}
                    </span>
                  </div>
                </div>
                )}
              </div>

              <div className="min-w-0 rounded-xl border border-border bg-elevated p-4">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-xs uppercase tracking-[0.18em] text-text-muted">
                    Cartão selecionado
                  </span>
                  <span className="text-lg font-semibold text-text">{card.name}</span>
                  <span className="text-sm text-text-muted">
                    {card.bank?.name || card.bankName || 'Banco não informado'}
                  </span>
                </div>

                <div className="mt-3 flex flex-col gap-3 xl:flex-row xl:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 text-xs uppercase tracking-[0.18em] text-text-muted">
                      Fatura no Cash
                    </div>
                    <select
                      aria-label="Fatura no Cash"
                      value={selectedTargetInvoiceKey}
                      onChange={(event) => handleTargetInvoiceChange(event.target.value)}
                      disabled={sourceBusy || bankLoading || targetInvoiceOptions.length === 0}
                      className="w-full rounded border border-border bg-background px-3 py-2 text-sm text-text focus:border-accent focus:outline-none focus:ring disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {targetInvoiceOptions.length === 0 ? (
                        <option value="">
                          {invoicesLoading
                            ? 'Carregando referencias de fatura...'
                            : 'Nenhuma referencia disponivel'}
                        </option>
                      ) : (
                        targetInvoiceOptions.map((option) => (
                          <option key={option.key} value={option.key}>
                            {bankData
                              ? `${formatReference(option.referenceMonth, option.referenceYear)} · vence ${formatCalendarDate(option.dueDate)}`
                              : getTargetInvoiceOptionLabel(option)}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <Button
                    variant="accent"
                    onClick={() => void runPreview()}
                    disabled={fileSelectionDisabled || (bankData ? isProvisional || (!hasMatchingBill && !startingProvisional) : !fileBase64)}
                    className="flex shrink-0 items-center justify-center gap-2 xl:mt-5"
                  >
                    {previewLoading ? (
                      <>
                        <RefreshCw size={16} className="animate-spin" />
                        Analisando
                      </>
                    ) : (
                      <>
                        <FileSearch size={16} />
                        {startingProvisional ? 'Iniciar provisória' : 'Analisar fatura'}
                      </>
                    )}
                  </Button>
                </div>

                {selectedTargetInvoice && (
                  <div className="mt-3 text-xs text-text-muted">
                    Referência escolhida ·{' '}
                    <span className="text-text">
                      {formatReference(
                        selectedTargetInvoice.referenceMonth,
                        selectedTargetInvoice.referenceYear
                      )}{' '}
                      • {getInvoiceDisplayStatusLabel(selectedTargetInvoice.status)} • vence{' '}
                      {formatCalendarDate(selectedTargetInvoice.dueDate)}
                      {selectedTargetInvoice.isProjected ? ' • projetada' : ''}
                    </span>
                  </div>
                )}
                {bankData && (
                  <p className="mt-2 text-xs text-text-muted">
                    {sessionCompleted
                      ? 'Reabra a conciliação concluída para fazer alterações.'
                      : isProvisional
                        ? 'Esta referência já tem uma provisória. Use “Atualizar fatura” para incluir compras ou usar a fatura definitiva.'
                      : startingProvisional
                        ? 'Confira a referência das compras selecionadas. Iniciar a provisória não importa lançamentos.'
                      : hasMatchingBill
                        ? 'Confira a referência sugerida pelo mês de vencimento. A análise não importa lançamentos.'
                        : bankData.unassigned?.length
                          ? 'Escolha a fatura do banco ou selecione as compras em “Sem fatura identificada”.'
                          : 'Escolha a fatura do banco para localizar o mês de referência no Cash.'}
                  </p>
                )}
              </div>
              </div>
            </Card>
          )}

          {sessionLoading && selectedTargetInvoice && (
            <Card>
              <div className="flex items-center gap-3 text-sm text-text-muted">
                <RefreshCw size={16} className="animate-spin text-accent" />
                Carregando o andamento salvo desta referencia...
              </div>
            </Card>
          )}

          {preview && (
            <Card className="p-0">
              <div
                role="region"
                aria-label="Resumo da fatura em conciliação"
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs uppercase tracking-[0.14em] text-text-muted">
                      Mês de referência
                    </span>
                    <span className="font-semibold text-text">
                      {formatReference(
                        preview.statement.referenceMonth,
                        preview.statement.referenceYear
                      )}
                    </span>
                  </div>
                  {isProvisional ? (
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-xs uppercase tracking-[0.14em] text-text-muted">Total parcial</span>
                      <span className="font-semibold text-text">{formatCurrency(preview.statement.totalAmount)}</span>
                    </div>
                  ) : preview.valueComparison ? (
                    <>
                      <div className="flex items-baseline gap-2">
                        <span className="text-xs uppercase tracking-[0.14em] text-text-muted">
                          {isOpenFinancePreview ? 'Open Finance' : 'Arquivo'}
                        </span>
                        <span className="font-semibold text-text">
                          {formatCurrency(issuerComparison
                            ? preview.statement.totalAmount
                            : preview.valueComparison.file.comparableAmount)}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-2">
                        <span className="text-xs uppercase tracking-[0.14em] text-text-muted">
                          {isOpenFinancePreview ? 'Cash' : 'Zenit'}
                        </span>
                        <span className="font-semibold text-text">
                          {formatCurrency(preview.valueComparison.zenit.totalAmount)}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-2">
                        <span className="text-xs uppercase tracking-[0.14em] text-text-muted">
                          Diferença
                        </span>
                        <span className="font-semibold text-text">
                          {formatCurrency(issuerComparison?.difference ?? preview.valueComparison.absoluteDifferenceAmount)}
                        </span>
                      </div>
                      {issuerComparison?.differsFromRows ? (
                        <span className="text-sm text-tone-amber">
                          Os lançamentos comparáveis somam {formatCurrency(preview.valueComparison.file.comparableAmount)}.
                          {' '}Confira a diferença com o total informado pelo banco.
                        </span>
                      ) : (
                      <span
                        className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${getValueComparisonStatusClasses(
                          preview.valueComparison.status
                        )}`}
                      >
                        {getValueComparisonStatusLabel(preview.valueComparison.status)}
                      </span>
                      )}
                    </>
                  ) : (
                    <div className="flex items-baseline gap-2">
                      <span className="text-xs uppercase tracking-[0.14em] text-text-muted">
                        Líquido das linhas
                      </span>
                      <span className="font-semibold text-text">
                        {formatCurrency(preview.statement.parsedNetAmount)}
                      </span>
                    </div>
                  )}
                </div>

                {session && displayedSessionProgress && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                        session.status === 'COMPLETED'
                          ? 'border-green-500/40 bg-tone-green-soft text-tone-green'
                          : 'border-blue-500/40 bg-tone-blue-soft text-tone-blue'
                      }`}
                    >
                      {isProvisional ? 'Provisória' : session.status === 'COMPLETED' ? 'Concluida' : 'Em andamento'}
                    </span>
                    {session.status === 'OPEN' && selectedTargetInvoice && (
                      <CreditCardReconciliationRefresh
                        key={`${session.id}:${session.revision}`}
                        session={session}
                        provisional={isProvisional ? {
                          currentIds: new Set(preview.items.map(item => item.id)),
                          matchesBill: bill => matchesBankBill(card, selectedTargetInvoice, bill)
                        } : undefined}
                        dueDate={isOpenFinancePreview ? preview.statement.dueDate : selectedTargetInvoice.dueDate}
                        disabled={fileSelectionDisabled || Boolean(creditItem) || confirmation.isOpen}
                        active={sessionActionLoading === 'REFRESH'}
                        hasDrafts={Boolean(Object.keys(draftEdits).length || Object.keys(localSystemSelections).length || selectedItemIds.length)}
                        onActiveChange={active => setSessionActionLoading(active ? 'REFRESH' : null)}
                        onConflict={() => void fetchReconciliationSession(selectedTargetInvoice)}
                        onApply={(workspace: ReconciliationWorkspace) => {
                          applyWorkspace(workspace, { resetTransient: true });
                          void fetchTargetInvoiceDetail(selectedTargetInvoice);
                          addToast('Fatura atualizada. Confira os itens em aberto.', 'success');
                        }}
                      />
                    )}
                    {session.status === 'COMPLETED' ? (
                      <Button
                        variant="outline"
                        onClick={() => void updateSessionStatus('OPEN')}
                        disabled={sessionActionLoading !== null || !sessionTargetReady}
                      >
                        {sessionActionLoading === 'STATUS' ? 'Reabrindo...' : 'Reabrir'}
                      </Button>
                    ) : (
                      <Button
                        variant="accent"
                        onClick={() => void updateSessionStatus('COMPLETED')}
                        title={
                          isProvisional
                            ? 'Use a fatura definitiva para concluir.'
                            : displayedSessionProgress.pendingCount > 0
                            ? 'Resolva ou ignore os itens pendentes antes de concluir a conciliacao.'
                            : undefined
                        }
                        disabled={
                          isProvisional ||
                          sessionActionLoading !== null ||
                          !sessionTargetReady ||
                          commitLoading ||
                          hasPendingSingleCommit ||
                          hasDecisionInFlight ||
                          displayedSessionProgress.pendingCount > 0
                        }
                      >
                        {sessionActionLoading === 'STATUS' ? 'Concluindo...' : 'Concluir'}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      onClick={() => void resetSession()}
                      disabled={
                        session.status === 'COMPLETED' ||
                        !sessionTargetReady ||
                        sessionActionLoading !== null ||
                        commitLoading ||
                        hasPendingSingleCommit ||
                        hasDecisionInFlight
                      }
                    >
                      {sessionActionLoading === 'RESET' ? 'Reiniciando...' : 'Reiniciar'}
                    </Button>
                  </div>
                )}
                {isProvisional && (
                  <div className="w-full border-t border-border pt-3 text-sm text-text-muted">
                    Use <strong>Atualizar fatura</strong> para incluir compras ou comparar com a fatura definitiva.
                    Você poderá concluir depois de confirmar a fatura do banco.
                    {Boolean(preview.statement.openFinance?.unavailableCount) && (
                      <p className="mt-1 text-tone-amber">
                        Compras que saíram da consulta e continuam no total parcial · {preview.statement.openFinance?.unavailableCount}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </Card>
          )}

          {preview && (
            <>
              <Card>
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="text-lg font-semibold text-text">
                    Conferência da conciliação
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <div
                      role="group"
                      aria-label="Modo de visualização da conciliação"
                      className="grid w-full grid-cols-3 rounded-lg border border-border bg-elevated p-1 sm:flex sm:w-auto"
                    >
                      <button
                        type="button"
                        aria-label="Visualização detalhada"
                        aria-pressed={reconciliationViewMode === 'DETAILED'}
                        onClick={() => changeReconciliationViewMode('DETAILED')}
                        className={`flex items-center justify-center gap-2 rounded-md px-1 py-2 text-xs font-medium transition-colors sm:px-3 sm:py-1.5 sm:text-sm ${
                          reconciliationViewMode === 'DETAILED'
                            ? 'bg-accent text-on-accent'
                            : 'text-text-muted hover:bg-elevated hover:text-text'
                        }`}
                      >
                        <Rows3 size={16} className="hidden sm:block" />
                        Detalhada
                      </button>
                      <button
                        type="button"
                        aria-label="Visualização lado a lado"
                        aria-pressed={reconciliationViewMode === 'SIDE_BY_SIDE'}
                        onClick={() => changeReconciliationViewMode('SIDE_BY_SIDE')}
                        className={`flex items-center justify-center gap-2 rounded-md px-1 py-2 text-xs font-medium transition-colors sm:px-3 sm:py-1.5 sm:text-sm ${
                          reconciliationViewMode === 'SIDE_BY_SIDE'
                            ? 'bg-accent text-on-accent'
                            : 'text-text-muted hover:bg-elevated hover:text-text'
                        }`}
                      >
                        <Columns2 size={16} className="hidden sm:block" />
                        Lado a lado
                      </button>
                      <button
                        type="button"
                        aria-label="Resumo da conferência de valores"
                        aria-pressed={reconciliationViewMode === 'SUMMARY'}
                        onClick={() => changeReconciliationViewMode('SUMMARY')}
                        className={`flex items-center justify-center gap-2 rounded-md px-1 py-2 text-xs font-medium transition-colors sm:px-3 sm:py-1.5 sm:text-sm ${
                          reconciliationViewMode === 'SUMMARY'
                            ? 'bg-accent text-on-accent'
                            : 'text-text-muted hover:bg-elevated hover:text-text'
                        }`}
                      >
                        <BarChart3 size={16} className="hidden sm:block" />
                        Resumo
                      </button>
                    </div>
                    {reconciliationViewMode !== 'SUMMARY' && (
                      <>
                        <Button
                          variant="outline"
                          onClick={handleExportPreviewCsv}
                          disabled={commitLoading}
                          className="flex items-center gap-2"
                        >
                          <Download size={16} />
                          Exportar CSV
                        </Button>
                        <Button
                          variant="outline"
                          onClick={handleToggleAllSelection}
                          disabled={
                            commitLoading ||
                            hasDecisionInFlight ||
                            sessionCompleted ||
                            selectableItemIds.length === 0
                          }
                        >
                          {allSelectableItemsSelected ? 'Desmarcar tudo' : 'Marcar tudo'}
                        </Button>
                        <Button
                          variant="accent"
                          onClick={() => void commitItems(selectedItemIds)}
                          disabled={
                            !sessionTargetReady ||
                            commitLoading ||
                            hasPendingSingleCommit ||
                            hasDecisionInFlight ||
                            sessionActionLoading !== null ||
                            sessionCompleted ||
                            categoriesLoading ||
                            selectedItemIds.length === 0 ||
                            selectedDraftIssues.missingDescriptionCount > 0 ||
                            selectedDraftIssues.missingCategoryCount > 0
                          }
                        >
                          {commitLoading
                            ? 'Importando...'
                            : `Importar ${selectedItemIds.length} selecionado(s)`}
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {reconciliationViewMode !== 'SUMMARY' && (
                  <>
                    <div className="mt-4 flex flex-wrap gap-2">
                      {filterButtons.map((filter) => (
                        <button
                          key={filter.value}
                          type="button"
                          onClick={() => setStatusFilter(filter.value)}
                          className={`rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
                            statusFilter === filter.value
                              ? 'border-accent bg-accent/10 text-accent'
                              : 'border-border bg-elevated text-text-muted hover:border-accent hover:text-accent'
                          }`}
                        >
                          {filter.label} ({filter.count})
                        </button>
                      ))}
                    </div>

                    <div className="mt-4 rounded-xl border border-border bg-elevated px-4 py-3 text-sm text-text-muted">
                      Seleção atual · <span className="font-semibold text-text">{selectedItems.length}</span>{' '}
                      item(ns) somando <span className="font-semibold text-text">{formatCurrency(selectedAmount)}</span>.
                      {selectedDraftIssues.missingDescriptionCount > 0 && (
                        <span className="block pt-2 text-tone-amber">
                          Revise {selectedDraftIssues.missingDescriptionCount} descricao(oes) antes de importar.
                        </span>
                      )}
                      {selectedDraftIssues.missingCategoryCount > 0 && (
                        <span className="block pt-1 text-tone-amber">
                          Selecione categoria para {selectedDraftIssues.missingCategoryCount} item(ns) marcado(s).
                        </span>
                      )}
                      {categoriesLoading && (
                        <span className="block pt-1 text-text-muted">Carregando categorias...</span>
                      )}
                    </div>
                  </>
                )}
              </Card>

              {reconciliationViewMode === 'SUMMARY' ? (
                <CreditCardReconciliationValueSummary
                  preview={preview}
                  analysis={valueAnalysis}
                  analysisLoading={valueAnalysisLoading}
                  analysisError={valueAnalysisError}
                  onRequestAnalysis={() => void requestValueAnalysis()}
                />
              ) : reconciliationViewMode === 'SIDE_BY_SIDE' ? (
                <CreditCardReconciliationSideBySide
                  renderFixedLinkAction={renderFixedLinkAction}
                  renderTransferAction={renderTransferAction}
                  canSelectFixedOccurrence={canSelectFixedOccurrence}
                  linkedFixedKeys={linkedFixedKeys}
                  renderExpenseEditor={renderExpenseEditor}
                  preview={preview}
                  rows={targetInvoiceTransactionRows}
                  identityCollisionRowIds={identityCollisionRowIds}
                  items={sideBySideItems}
                  filteredItemIds={filteredItemIds}
                  selectedItemSet={selectedItemSet}
                  focusedPreviewItemId={focusedPreviewItemId}
                  highlightedSystemTransactionRowIds={focusedMatchResolution.rowIds}
                  resolvedSystemTransactionIds={resolvedSystemTransactionIds}
                  focusedMatchOutsideTargetCount={focusedMatchResolution.outsideTargetCount}
                  focusedMatchUnresolvedCount={focusedMatchResolution.unresolvedCount}
                  focusedMatchHasIdentityCollision={focusedMatchResolution.hasIdentityCollision}
                  focusedSelectedSystemTransactionKey={
                    focusedPreviewItemId
                      ? localSystemSelections[focusedPreviewItemId] || ''
                      : ''
                  }
                  sessionStatus={session?.status || 'OPEN'}
                  targetInvoiceDetailLoading={targetInvoiceDetailLoading}
                  targetInvoiceDetailAvailable={Boolean(targetInvoiceDetail)}
                  targetInvoiceDetailError={targetInvoiceDetailError}
                  selectedTargetInvoice={selectedTargetInvoice}
                  commitLoading={commitLoading}
                  committingItemIds={committingItemIds}
                  decisionItemIds={decisionItemIds}
                  sessionActionLoading={sessionActionLoading !== null}
                  sessionTargetReady={sessionTargetReady}
                  mobilePanel={reconciliationMobilePanel}
                  itemRefs={comparisonItemRefs}
                  systemTransactionRefs={systemTransactionRefs}
                  comparisonStatusRef={comparisonStatusRef}
                  onMobilePanelChange={setReconciliationMobilePanel}
                  onSelectPreviewItem={handlePreviewItemFocus}
                  onSelectSystemTransaction={handleLocalSystemSelectionChange}
                  onToggleImportSelection={handleToggleSelection}
                  onAddCredit={(item) => setCreditItemId(item.id)}
                  onConfirmExisting={(itemId, transactionId) =>
                    void updateItemDecision(itemId, 'CONFIRM_EXISTING', [transactionId])
                  }
                  onUnconfirmExisting={(itemId) =>
                    void updateItemDecision(itemId, 'UNCONFIRM_EXISTING')
                  }
                  onUnlinkFixed={(itemId) => void updateItemDecision(itemId, 'UNLINK_FIXED')}
                  onIgnore={(itemId) => void updateItemDecision(itemId, 'IGNORE')}
                  onRestore={(itemId) => void updateItemDecision(itemId, 'RESTORE')}
                  onRetryTargetInvoiceDetail={() => {
                    if (selectedTargetInvoice) {
                      void fetchTargetInvoiceDetail(selectedTargetInvoice);
                    }
                  }}
                />
              ) : (
              <div className="space-y-4">
                {filteredItems.map((item) => {
                  const selectable = isManuallyImportable(item);
                  const resolution = getItemResolution(item);
                  const itemCommitLoading = committingItemIds.includes(item.id);
                  const itemDecisionLoading = decisionItemIds.includes(item.id);
                  const localSelectionKey = localSystemSelections[item.id] || '';
                  const selectedSystemTransaction = targetInvoiceTransactionsByKey.get(localSelectionKey || getLinkedFixedKey(item) || '');
                  const otherLocalSelectionKeys = new Set(
                    Object.entries(localSystemSelections)
                      .filter(([entryItemId]) => entryItemId !== item.id)
                      .map(([, transactionKey]) => transactionKey)
                  );
                  const itemMatchedTransactionAliases = new Set(
                    item.matchedTransactions.flatMap(getMatchedTransactionSystemAliases)
                  );
                  const availableSystemTransactions = targetInvoiceTransactions.filter(
                    (transaction) => {
                          if (transaction.isExternalCreditCardSettlement) {
                            return false;
                          }
                          if (usesFixedLink(item, transaction)) {
                            return canSelectFixedOccurrence(item, transaction);
                          }

                          const transactionKey = getSystemInvoiceTransactionKey(transaction);

                          if (
                            transaction.id &&
                            resolvedSystemTransactionIds.has(transaction.id)
                          ) {
                            return false;
                          }

                          if (transactionKey === localSelectionKey) {
                            return true;
                          }

                          if (
                            getSystemInvoiceTransactionAliases(transaction).some((alias) =>
                              previewMatchedTransactionKeys.has(alias)
                            ) &&
                            !getSystemInvoiceTransactionAliases(transaction).some((alias) =>
                              itemMatchedTransactionAliases.has(alias)
                            )
                          ) {
                            return false;
                          }

                          return !otherLocalSelectionKeys.has(transactionKey);
                    }
                  );
                  const bankDateLabel = item.purchaseDate
                    ? formatCalendarDate(item.purchaseDate)
                    : `Referencia ${formatReference(
                        preview.statement.referenceMonth,
                        preview.statement.referenceYear
                      )}`;

                  return (
                    <Card key={item.id} className="overflow-visible p-0">
                      <div className="grid divide-y divide-border xl:grid-cols-2 xl:divide-x xl:divide-y-0">
                        <div className="px-5 py-4">
                          <div className="mb-3 text-xs uppercase tracking-[0.22em] text-text-subtle">
                            Na fatura do banco
                          </div>
                          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                            <div className="flex items-start gap-3">
                              <input
                                type="checkbox"
                                checked={selectedItemSet.has(item.id)}
                                disabled={
                                  !selectable ||
                                  commitLoading ||
                                  itemCommitLoading ||
                                  hasDecisionInFlight ||
                                  sessionCompleted
                                }
                                onChange={(event) =>
                                  handleToggleSelection(item.id, event.target.checked)
                                }
                                className="mt-1 h-4 w-4 rounded border-border-strong bg-background text-accent focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
                              />
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs uppercase tracking-[0.18em] text-text-subtle">
                                    Item {item.sequence}
                                  </span>
                                  <span
                                    className={`rounded-full border px-2.5 py-1 text-xs font-medium ${getStatusClasses(getDisplayedItemStatus(item))}`}
                                  >
                                    {getItemStatusLabel(item)}
                                  </span>
                                  <span className="rounded-full border border-border px-2.5 py-1 text-xs text-text-muted">
                                    {getSectionLabel(item.sourceSection)}
                                  </span>
                                  {resolution !== 'PENDING' && (
                                    <span className="rounded-full border border-violet-500/40 bg-tone-violet-soft px-2.5 py-1 text-xs text-tone-violet">
                                      {getResolutionLabel(
                                        resolution,
                                        item.progress?.resolutionData
                                      )}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-2 text-base font-semibold text-text">
                                  {item.sourceDescription}
                                </div>
                                <CardBankMetadata item={item} />
                                {shouldShowMatchReason(item) && (
                                  <div className="mt-2 text-sm text-text-muted">
                                    {getReasonLabel(item)}
                                  </div>
                                )}
                                {item.nonImportableReason && (
                                  <div className="mt-2 text-sm text-tone-amber">
                                    {item.nonImportableReason}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-col items-start gap-2 lg:items-end">
                              <div className="text-2xl font-semibold text-text">
                                {formatCurrency(item.amount)}
                              </div>
                              <div className="flex flex-wrap gap-2 lg:justify-end">
                                {renderTransferAction(item)}
                                {renderFixedLinkAction(item)}
                                {item.canImportAsCredit && !isImportBlocked(item) && !isOpenFinanceExactMatch(item) && resolution === 'PENDING' && (
                                  <Button
                                    variant="accent"
                                    onClick={() => setCreditItemId(item.id)}
                                    disabled={
                                      !sessionTargetReady ||
                                      commitLoading ||
                                      hasPendingSingleCommit ||
                                      hasDecisionInFlight ||
                                      sessionActionLoading !== null ||
                                      sessionCompleted ||
                                      itemCommitLoading
                                    }
                                    className="flex items-center gap-2 text-sm"
                                  >
                                    {itemCommitLoading && (
                                      <RefreshCw size={14} className="animate-spin" />
                                    )}
                                    {itemCommitLoading ? 'Lançando...' : 'Lançar como crédito'}
                                  </Button>
                                )}
                                {canIgnoreItem(item) && (
                                  <Button
                                    variant="outline"
                                    onClick={() => void updateItemDecision(item.id, 'IGNORE')}
                                    disabled={
                                      !sessionTargetReady ||
                                      commitLoading ||
                                      hasPendingSingleCommit ||
                                      hasDecisionInFlight ||
                                      sessionActionLoading !== null ||
                                      sessionCompleted ||
                                      itemCommitLoading ||
                                      itemDecisionLoading
                                    }
                                    className="flex items-center gap-2 text-sm"
                                  >
                                    {itemDecisionLoading ? 'Salvando...' : 'Ignorar'}
                                  </Button>
                                )}
                                {resolution === 'IGNORED' && (
                                  <Button
                                    variant="outline"
                                    onClick={() => void updateItemDecision(item.id, 'RESTORE')}
                                    disabled={
                                      !sessionTargetReady ||
                                      commitLoading ||
                                      hasPendingSingleCommit ||
                                      hasDecisionInFlight ||
                                      sessionActionLoading !== null ||
                                      sessionCompleted ||
                                      itemDecisionLoading
                                    }
                                    className="flex items-center gap-2 text-sm"
                                  >
                                    {itemDecisionLoading ? 'Salvando...' : 'Voltar a conferir'}
                                  </Button>
                                )}
                                {resolution === 'CONFIRMED_EXISTING' && (
                                  <Button
                                    variant="outline"
                                    onClick={() =>
                                      void updateItemDecision(item.id, 'UNCONFIRM_EXISTING')
                                    }
                                    disabled={
                                      !sessionTargetReady ||
                                      commitLoading ||
                                      hasPendingSingleCommit ||
                                      hasDecisionInFlight ||
                                      sessionActionLoading !== null ||
                                      sessionCompleted ||
                                      itemDecisionLoading
                                    }
                                    className="flex items-center gap-2 text-sm"
                                  >
                                    {itemDecisionLoading
                                      ? 'Removendo vínculo...'
                                      : 'Remover vínculo'}
                                  </Button>
                                )}
                                {resolution === 'LINKED_FIXED' && (
                                  <Button
                                    variant="outline"
                                    onClick={() => void updateItemDecision(item.id, 'UNLINK_FIXED')}
                                    disabled={
                                      !sessionTargetReady ||
                                      commitLoading ||
                                      hasPendingSingleCommit ||
                                      hasDecisionInFlight ||
                                      sessionActionLoading !== null ||
                                      sessionCompleted ||
                                      itemDecisionLoading
                                    }
                                    className="flex items-center gap-2 text-sm"
                                  >
                                    {itemDecisionLoading
                                      ? 'Removendo vínculo...'
                                      : 'Remover vínculo'}
                                  </Button>
                                )}
                              </div>
                              {resolution === 'CONFIRMED_EXISTING' && (
                                <div className="max-w-md text-xs text-text-muted lg:text-right">
                                  Remove apenas a confirmação desta conciliação; o lançamento
                                  financeiro não será alterado.
                                </div>
                              )}
                              {resolution === 'LINKED_FIXED' && (
                                <div className="max-w-md text-xs text-text-muted lg:text-right">
                                  Remover o vínculo preserva a recorrência e os lançamentos existentes.
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                            <div>
                              <div className="text-xs uppercase tracking-[0.18em] text-text-subtle">
                                Data da compra
                              </div>
                              <div className="mt-1 text-sm text-text">{bankDateLabel}</div>
                            </div>
                            <div>
                              <div className="text-xs uppercase tracking-[0.18em] text-text-subtle">
                                Parcela
                              </div>
                              <div className="mt-1 text-sm text-text">
                                {formatInstallmentLabel(
                                  item.installmentNumber,
                                  item.totalInstallments
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="text-xs uppercase tracking-[0.18em] text-text-subtle">
                                Cartao na fatura
                              </div>
                              <div className="mt-1 text-sm text-text">
                                {item.cardSuffix ? `Final ${item.cardSuffix}` : '-'}
                              </div>
                            </div>
                            <div>
                              <div className="text-xs uppercase tracking-[0.18em] text-text-subtle">
                                Correspondencias
                              </div>
                              <div className="mt-1 text-sm text-text">
                                {item.matchedTransactions.length}
                              </div>
                            </div>
                          </div>

                          {selectable && renderExpenseEditor(item)}
                        </div>

                        <div className="bg-elevated px-5 py-4">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="text-xs uppercase tracking-[0.22em] text-text-subtle">
                                No Zenit
                              </div>
                              <div className="mt-2 text-sm text-text-muted">
                                {selectedTargetInvoice
                                  ? `Fatura ${formatReference(
                                      selectedTargetInvoice.referenceMonth,
                                      selectedTargetInvoice.referenceYear
                                    )}`
                                  : 'Selecione a fatura-alvo'}
                              </div>
                            </div>
                            <span className="rounded-full border border-border px-2.5 py-1 text-xs text-text-muted">
                                  {selectedSystemTransaction && isFixedInvoiceRow(selectedSystemTransaction)
                                    ? resolution === 'LINKED_FIXED' ? 'Ocorrência associada' : 'Fixa selecionada'
                                    : getMatchSummaryLabel(item)}
                            </span>
                          </div>

                          <div className="mt-4 space-y-3">
                            {item.matchedTransactions.length > 0 && !selectedSystemTransaction ? (
                              item.matchedTransactions.map((transaction) => (
                                <div
                                  key={`${item.id}-${transaction.matchKey}`}
                                  className="rounded-lg border border-border bg-elevated px-4 py-3"
                                >
                                  <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                                    <div>
                                      <div className="flex flex-wrap items-center gap-2">
                                        <div className="font-medium text-text">
                                          {transaction.description}
                                        </div>
                                        {resolution === 'PENDING' && item.historySuggestedMatchKey === transaction.matchKey && (
                                          <HistoricalMatchLabel item={item} />
                                        )}
                                        {transaction.fixedTemplateId && (
                                          <span className="rounded-full border border-sky-500/40 bg-tone-sky-soft px-2 py-0.5 text-[11px] font-medium text-tone-sky">
                                            {transaction.matchSource === 'PROJECTED_FIXED' ? 'Fixa projetada' : 'Fixa lançada'}
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-1 text-sm text-text-muted">
                                        {transaction.matchSource === 'PROJECTED_FIXED'
                                          ? `Fechamento em ${formatCalendarDate(transaction.date)}`
                                          : `Compra em ${formatCalendarDate(transaction.date)}`}{' '}
                                        • parcela{' '}
                                        {formatInstallmentLabel(
                                          transaction.installmentNumber,
                                          transaction.totalInstallments
                                        )}
                                        {transaction.invoiceReference
                                          ? ` • fatura ${transaction.invoiceReference}`
                                          : ''}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-3">
                                      <div className="text-sm font-semibold text-text">
                                        {formatCurrency(transaction.amount)}
                                      </div>
                                      {transaction.matchSource === 'TRANSACTION' &&
                                        transaction.id && (
                                          <Link
                                            href={`/financial/transactions/${transaction.id}`}
                                            className="text-sm font-medium text-accent hover:text-accent-hover"
                                          >
                                            Abrir
                                          </Link>
                                        )}
                                      {transaction.matchSource === 'PROJECTED_FIXED' &&
                                        transaction.fixedTemplateId && (
                                          <Link
                                            href={`/financial/fixed-transactions/${transaction.fixedTemplateId}`}
                                            className="text-sm font-medium text-accent hover:text-accent-hover"
                                          >
                                            Abrir fixa
                                          </Link>
                                        )}
                                    </div>
                                  </div>
                                </div>
                              ))
                            ) : targetInvoiceDetailLoading ? (
                              <div className="rounded-lg border border-border bg-elevated px-4 py-6 text-sm text-text-muted">
                                Carregando itens da fatura do Zenit...
                              </div>
                            ) : selectedSystemTransaction ? (
                              <div className="rounded-lg border border-border bg-elevated px-4 py-3">
                                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                                  <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <div className="font-medium text-text">
                                        {selectedSystemTransaction.description}
                                      </div>
                                      {resolution === 'PENDING' && item.historySuggestedMatchKey === localSelectionKey && (
                                        <HistoricalMatchLabel item={item} />
                                      )}
                                      {isFixedInvoiceRow(selectedSystemTransaction) && (
                                        <span className="rounded-full border border-sky-500/40 bg-tone-sky-soft px-2 py-0.5 text-[11px] font-medium text-tone-sky">
                                          {selectedSystemTransaction.id == null ? 'Fixa projetada' : 'Fixa lançada'}
                                        </span>
                                      )}
                                      {selectedSystemTransaction.category && (
                                        <span
                                          className="rounded-full px-2 py-0.5 text-[11px] font-medium text-text"
                                          style={{
                                            backgroundColor:
                                              selectedSystemTransaction.category.color
                                          }}
                                        >
                                          {selectedSystemTransaction.category.name}
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-1 text-sm text-text-muted">
                                      {getSystemTransactionDateLabel(selectedSystemTransaction)} •
                                      parcela{' '}
                                      {formatInstallmentLabel(
                                        selectedSystemTransaction.installmentNumber ?? null,
                                        selectedSystemTransaction.totalInstallments ?? null
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-3">
                                    <div className="text-sm font-semibold text-text">
                                      {formatCurrency(selectedSystemTransaction.amount)}
                                    </div>
                                    {selectedSystemTransaction.id != null && (
                                      <Link
                                        href={`/financial/transactions/${selectedSystemTransaction.id}`}
                                        className="text-sm font-medium text-accent hover:text-accent-hover"
                                      >
                                        Abrir
                                      </Link>
                                    )}
                                    {selectedSystemTransaction.id == null &&
                                      selectedSystemTransaction.fixedTemplateId && (
                                        <Link
                                          href={`/financial/fixed-transactions/${selectedSystemTransaction.fixedTemplateId}`}
                                          className="text-sm font-medium text-accent hover:text-accent-hover"
                                        >
                                          Abrir fixa
                                        </Link>
                                      )}
                                  </div>
                                </div>
                              </div>
                            ) : targetInvoiceDetail ? (
                              <div className="rounded-lg border border-dashed border-border bg-elevated px-4 py-6 text-sm text-text-muted">
                                Nenhum item relacionado na fatura do Zenit para este lancamento.
                              </div>
                            ) : (
                              <div className="rounded-lg border border-dashed border-border bg-elevated px-4 py-6 text-sm text-text-muted">
                                A referencia selecionada ainda nao expoe itens da fatura do Zenit
                                para comparacao visual.
                              </div>
                            )}

                            {resolution === 'PENDING' && !isConfirmationBlocked(item) &&
                              item.status !== 'NOT_IMPORTABLE' && (
                              <div className="rounded-lg border border-border bg-elevated px-4 py-3">
                                <div className="text-xs uppercase tracking-[0.18em] text-text-subtle">
                                  Selecionar contraparte na fatura do Zenit
                                </div>
                                <select
                                  aria-label="Selecionar contraparte na fatura do Zenit"
                                  value={localSelectionKey}
                                  onChange={(event) =>
                                    handleLocalSystemSelectionChange(item.id, event.target.value)
                                  }
                                  disabled={
                                    !sessionTargetReady ||
                                    sessionCompleted || commitLoading || hasPendingSingleCommit || hasDecisionInFlight ||
                                    sessionActionLoading !== null || Boolean(targetInvoiceDetailError) ||
                                    targetInvoiceDetailLoading ||
                                    (!selectedSystemTransaction &&
                                      availableSystemTransactions.length === 0)
                                  }
                                  className="mt-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-text focus:border-accent focus:outline-none"
                                >
                                  <option value="">
                                    {availableSystemTransactions.length > 0
                                      ? 'Nenhum item selecionado'
                                      : 'Nenhum item disponivel'}
                                  </option>
                                  {availableSystemTransactions.map((transaction) => {
                                    const transactionDate = transaction.date || transaction.dueDate;
                                    const transactionKey = getSystemInvoiceTransactionKey(transaction);

                                    return (
                                      <option
                                        key={transactionKey}
                                        value={transactionKey}
                                      >
                                        {item.historySuggestedMatchKey === transactionKey && `${historicalMatchTitle(item)} · `}
                                        {isFixedInvoiceRow(transaction) && (transaction.id == null ? 'Fixa projetada · ' : 'Fixa lançada · ')}
                                        {`${transaction.description} • ${formatCurrency(
                                          transaction.amount
                                        )} • ${
                                          transactionDate
                                            ? formatCalendarDate(transactionDate)
                                            : 'sem data'
                                        } • ${formatInstallmentLabel(
                                          transaction.installmentNumber ?? null,
                                          transaction.totalInstallments ?? null
                                        )}`}
                                      </option>
                                    );
                                  })}
                                </select>
                                {selectedSystemTransaction?.id && !usesFixedLink(item, selectedSystemTransaction) && (
                                  <Button
                                    variant="accent"
                                    onClick={() =>
                                      void updateItemDecision(item.id, 'CONFIRM_EXISTING', [
                                        selectedSystemTransaction.id as number
                                      ])
                                    }
                                    disabled={
                                      !sessionTargetReady ||
                                      targetInvoiceDetailLoading ||
                                      commitLoading ||
                                      hasPendingSingleCommit ||
                                      hasDecisionInFlight ||
                                      sessionActionLoading !== null ||
                                      sessionCompleted ||
                                      itemDecisionLoading
                                    }
                                    className="mt-3"
                                  >
                                    {itemDecisionLoading
                                      ? 'Salvando...'
                                      : 'Confirmar correspondencia existente'}
                                  </Button>
                                )}
                                <div className="mt-2 text-sm text-text-muted">
                                  {selectedSystemTransaction && usesFixedLink(item, selectedSystemTransaction)
                                    ? 'Confirme o vínculo com a fixa nas ações do item.'
                                    : 'Selecione a contraparte correta e confirme para gravar este checkpoint no andamento da conciliacao.'}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </Card>
                  );
                })}

                {filteredItems.length === 0 && (
                  <Card>
                    <div className="py-10 text-center text-text-muted">
                      Nenhum item encontrado para o filtro atual.
                    </div>
                  </Card>
                )}
              </div>
              )}

              {commitResult && (
                <Card>
                  <div
                    role="region"
                    aria-label="Resultado do ultimo processamento"
                  >
                    <div className="flex items-center gap-2 text-lg font-semibold text-text">
                      <CheckCircle2 size={18} className="text-accent" />
                      Resultado do ultimo processamento
                    </div>
                    <div className="mt-4 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
                      {[
                        ['Selecionados', commitResult.summary.selectedCount],
                        ['Criados', commitResult.summary.createdCount],
                        ['Fixas vinculadas', commitResult.summary.linkedFixedCount],
                        ['Duplicidades', commitResult.summary.skippedDuplicateCount],
                        ['Nao importaveis', commitResult.summary.skippedNotImportableCount],
                        ['Falhas', commitResult.summary.failedCount]
                      ].map(([label, value]) => (
                        <div
                          key={String(label)}
                          className="rounded-lg border border-border bg-elevated px-4 py-3"
                        >
                          <div className="text-xs uppercase tracking-[0.14em] text-text-subtle">
                            {label}
                          </div>
                          <div className="mt-1 text-lg font-semibold text-text">{value}</div>
                        </div>
                      ))}
                    </div>
                    <div className="mt-4 space-y-2">
                      {commitResult.results.map((result) => {
                        const successful = isSuccessfulCommitResult(result, preview);

                        return (
                          <div
                            key={`${result.itemId}-${result.status}`}
                            className={`rounded-lg border px-4 py-3 text-sm ${
                              successful
                                ? 'border-green-500/30 bg-tone-green-soft text-tone-green'
                                : 'border-amber-500/40 bg-tone-amber-soft text-tone-amber'
                            }`}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold">{result.itemId}</span>
                              <span className="rounded-full border border-current/30 px-2 py-0.5 text-xs">
                                {result.status === 'SKIPPED_DUPLICATE' && successful
                                  ? 'Fixa ja vinculada'
                                  : getCommitResultStatusLabel(result.status)}
                              </span>
                            </div>
                            <div className="mt-1">{result.message}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </Card>
              )}

            </>
          )}
        </div>
      )}
      <ConfirmationModal
        isOpen={confirmation.isOpen}
        onClose={confirmation.handleClose}
        onConfirm={confirmation.handleConfirm}
        title={confirmation.options.title}
        message={confirmation.options.message}
        confirmText={confirmation.options.confirmText}
        cancelText={confirmation.options.cancelText}
        type={confirmation.options.type}
        loading={confirmation.loading}
      />
      <CreditCardCreditModal
        key={creditItem?.id}
        isOpen={Boolean(creditItem)}
        accountId={accountId}
        title="Lançar crédito da conciliação"
        submitting={Boolean(creditItem && committingItemIds.includes(creditItem.id))}
        descriptionDraft={creditItem ? {
          value: itemDrafts[creditItem.id].description,
          onChange: (description) => editItemDraft(creditItem.id, { description })
        } : undefined}
        initialAmount={creditItem?.amount || '0'}
        initialDate={(creditItem?.purchaseDate || preview?.statement.dueDate || '').slice(0, 10)}
        initialCreditKind={creditItem?.kind === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'REFUND'}
        lockStatementFields
        onClose={() => setCreditItemId(null)}
        onSubmit={handleCreditSubmit}
      />
    </DashboardLayout>
  );
}

export default function CreditCardReconciliationPage() {
  const { query } = useRouter();
  return (
    <PageGuard requiredRole="USER" requiredPermission="FINANCIAL_ACCOUNTS">
      <CreditCardReconciliationPageInner key={String(query.accountId)} />
    </PageGuard>
  );
}
