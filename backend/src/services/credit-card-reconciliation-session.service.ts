import prisma from '../lib/prisma';
import { createHash, randomUUID } from 'crypto';
import {
  AccountType,
  CreditCardCreditKind,
  CreditCardInvoiceStatus,
  CreditCardReconciliationItemResolution,
  CreditCardReconciliationSessionStatus,
  FinancialTransactionImportSourceType,
  Prisma,
  PrismaClient,
  TransactionStatus,
  TransactionType
} from '@prisma/client';
import CreditCardStatementReconciliationService, {
  addReconciliationDescriptionSuggestions,
  type CreditCardReconciliationSourceType,
  type ReconciliationCommitResult,
  type ReconciliationPreviewItem,
  type ReconciliationPreviewResult
} from './credit-card-statement-reconciliation.service';
import FinancialTransactionService from './financial-transaction.service';
import CreditCardReconciliationValueAnalysisService from './credit-card-reconciliation-value-analysis.service';
import { recordCreditCardDescriptionHistory } from './credit-card-reconciliation-history.service';
import { markRefreshChanged, planCardRefresh } from './credit-card-reconciliation-refresh';
import { decisionEvidence, previousDecisions } from './credit-card-provisional-decisions';
import { parseCreditCardOfx } from './credit-card-ofx-parser';
import { OpenFinanceError } from './open-finance-access';
import {
  checkSessionOwner, fetchCardSnapshot, fetchProvisionalSnapshot, validateCardLink, verifyCardSnapshot
} from './credit-card-open-finance-snapshot';

const PARSER_VERSION = 2;
const ACTIVE_MUTATION_TTL_MS = 10 * 60 * 1000;

export type CreditCardReconciliationSessionContext = {
  accountId: number;
  companyId: number;
  userId: number;
  role?: string;
  appKey?: string | null;
};

export type CreditCardReconciliationSessionErrorCode =
  | 'ACCOUNT_INACTIVE'
  | 'ITEM_STATE_CONFLICT'
  | 'MUTATION_IN_PROGRESS'
  | 'RECONCILIATION_SESSION_NOT_FOUND'
  | 'REVISION_CONFLICT'
  | 'SESSION_COMPLETED'
  | 'SESSION_FILE_CONFLICT'
  | 'SESSION_SNAPSHOT_MISMATCH'
  | 'SESSION_TARGET_PAID'
  | 'TRANSACTION_ALREADY_CLAIMED';

export class CreditCardReconciliationSessionError extends Error {
  readonly statusCode: number;
  readonly code: CreditCardReconciliationSessionErrorCode;
  readonly currentRevision?: number;
  readonly currentSessionId?: number;

  constructor(
    message: string,
    code: CreditCardReconciliationSessionErrorCode,
    statusCode = 400,
    context?: { currentRevision?: number; currentSessionId?: number }
  ) {
    super(message);
    this.name = 'CreditCardReconciliationSessionError';
    this.code = code;
    this.statusCode = statusCode;
    this.currentRevision = context?.currentRevision;
    this.currentSessionId = context?.currentSessionId;
  }
}

type StartSessionInput = {
  targetReferenceYear: number;
  targetReferenceMonth: number;
  replace?: boolean;
  expectedSessionId?: number;
  expectedRevision?: number;
} & (
  | { sourceType: Exclude<CreditCardReconciliationSourceType, 'OPEN_FINANCE'>; fileBase64: string; fileName: string }
  | { sourceType: 'OPEN_FINANCE'; billKey: string }
  | { sourceType: 'OPEN_FINANCE'; provisionalItemKeys: string[] }
);

type RefreshInput = { expectedRevision: number; previewToken?: string } & (
  | { sourceType: Exclude<CreditCardReconciliationSourceType, 'OPEN_FINANCE'>; fileBase64: string; fileName: string }
  | { sourceType: 'OPEN_FINANCE'; billKey?: string; provisionalItemKeys?: string[] }
);

type RefreshPreview = Pick<ReturnType<typeof planCardRefresh>, 'summary' | 'changes'> & {
  unavailable?: Array<{ id: string; description: string; date: string | null; amount: string }>;
  previewToken: string;
  unchanged: boolean;
  previousTotal: string;
  total: string;
};

type CommitSelection = {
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
};

type ItemDecisionInput = {
  expectedRevision: number;
  previousDecisionToken?: string;
  decision:
    | 'TRANSFER_PREVIOUS'
    | 'REVIEW_DISTINCT'
    | 'CONFIRM_EXISTING'
    | 'IGNORE'
    | 'RESTORE'
    | 'UNCONFIRM_EXISTING'
    | 'UNLINK_FIXED';
  transactionIds?: number[];
};

type AutomaticMatchSuppression = {
  mode: 'AUTO_MATCH_SUPPRESSED';
  suppressedResolution: 'CONFIRMED_EXISTING' | 'LINKED_FIXED';
  matchKey: string | null;
  transactionId: number | null;
  transactionIds: number[];
  fixedTemplateId?: number | null;
  occurrenceKey?: string | null;
};

type CommitOverrideEligibility = {
  itemId: string;
  fingerprint: string;
  forceImport: boolean;
  forceLinkFixed: boolean;
  completeMappedFixed: boolean;
};

function asJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function decodeFile(fileBase64: string) {
  const normalized = fileBase64.includes(',')
    ? fileBase64.slice(fileBase64.indexOf(',') + 1)
    : fileBase64;
  const buffer = Buffer.from(normalized, 'base64');

  if (buffer.length === 0) {
    throw new Error('Arquivo da fatura invalido');
  }

  return buffer;
}

function sha256(value: Buffer | string) {
  return createHash('sha256').update(value).digest('hex');
}

type ItemIdentitySnapshot = Pick<
  ReconciliationPreviewItem,
  | 'kind'
  | 'direction'
  | 'amount'
  | 'signedAmount'
  | 'purchaseDate'
  | 'datePrecision'
  | 'installmentNumber'
  | 'totalInstallments'
  | 'sourceDescription'
  | 'sourceSection'
  | 'cardSuffix'
  | 'canImport'
  | 'nonImportableReason'
> & {
  id: string;
  canImportAsCredit?: boolean;
};

function stableItemIdentitySeed(item: ItemIdentitySnapshot) {
  return JSON.stringify({
    kind: item.kind,
    direction: item.direction,
    amount: item.amount,
    signedAmount: item.signedAmount,
    purchaseDate: item.purchaseDate,
    datePrecision: item.datePrecision,
    installmentNumber: item.installmentNumber,
    totalInstallments: item.totalInstallments,
    sourceDescription: item.sourceDescription,
    sourceSection: item.sourceSection,
    cardSuffix: item.cardSuffix
  });
}

function legacyItemIdentitySeed(item: ItemIdentitySnapshot) {
  return JSON.stringify({
    kind: item.kind,
    direction: item.direction,
    amount: item.amount,
    signedAmount: item.signedAmount,
    purchaseDate: item.purchaseDate,
    datePrecision: item.datePrecision,
    installmentNumber: item.installmentNumber,
    totalInstallments: item.totalInstallments,
    sourceDescription: item.sourceDescription,
    sourceSection: item.sourceSection,
    cardSuffix: item.cardSuffix,
    canImport: item.canImport,
    nonImportableReason: item.nonImportableReason
  });
}

function transitionalCreditItemIdentitySeed(item: ItemIdentitySnapshot) {
  return JSON.stringify({
    kind: item.kind,
    direction: item.direction,
    amount: item.amount,
    signedAmount: item.signedAmount,
    purchaseDate: item.purchaseDate,
    datePrecision: item.datePrecision,
    installmentNumber: item.installmentNumber,
    totalInstallments: item.totalInstallments,
    sourceDescription: item.sourceDescription,
    sourceSection: item.sourceSection,
    cardSuffix: item.cardSuffix,
    canImport: item.canImport,
    canImportAsCredit: item.canImportAsCredit,
    nonImportableReason: item.nonImportableReason
  });
}

function buildItemIdentityRecords(
  items: ItemIdentitySnapshot[],
  buildSeed: (item: ItemIdentitySnapshot) => string
) {
  const occurrences = new Map<string, number>();

  return items.map((item, index) => {
    const seed = buildSeed(item);
    const occurrence = (occurrences.get(seed) || 0) + 1;
    const position = index + 1;
    occurrences.set(seed, occurrence);

    return {
      sourceItemId: item.id,
      identityKey: sha256(`${seed}|occurrence:${occurrence}|position:${position}`),
      position
    };
  });
}

function buildPersistedItemRecords(preview: ReconciliationPreviewResult) {
  const identities = buildItemIdentityRecords(preview.items, stableItemIdentitySeed);

  return identities.map((identity, index) => ({
    ...identity,
    snapshot: asJson(preview.items[index])
  }));
}

function buildMatchKeyUsage(items: ReconciliationPreviewItem[]) {
  const usage = new Map<string, number>();

  for (const item of items) {
    const itemMatchKeys = new Set(item.matchedTransactions.map((match) => match.matchKey));
    for (const matchKey of itemMatchKeys) {
      usage.set(matchKey, (usage.get(matchKey) || 0) + 1);
    }
  }

  return usage;
}

function manualFixedTarget(item: any): { matchKey: string; occurrenceKey: string } | null {
  const data = item.resolutionData;
  if (item.resolution !== CreditCardReconciliationItemResolution.LINKED_FIXED || data?.action !== 'LINK_FIXED') return null;
  if (data.mode === 'MANUAL_PROJECTED' || data.mode === 'ALREADY_MAPPED' || data.mode === 'MATERIALIZED_FIXED') {
    if (typeof data.matchKey === 'string' && typeof data.occurrenceKey === 'string') return data;
  }
  if (data.mode != null && data.mode !== 'ALREADY_MAPPED') return null;

  // Older human links saved the action, but no occurrence ID. Only the single
  // projection in their original snapshot can identify that choice on reopening.
  const snapshot = item.snapshot as ReconciliationPreviewItem;
  const matches = snapshot?.matchedTransactions?.filter(match => match.matchSource === 'PROJECTED_FIXED');
  const match = matches?.length === 1 ? matches[0] : null;
  if (!match?.fixedTemplateId || !match.occurrenceKey || match.matchKey !== `projected-fixed:${match.fixedTemplateId}:${match.occurrenceKey}`) return null;
  return { matchKey: match.matchKey, occurrenceKey: match.occurrenceKey };
}

function canCommitItem(item: any, selection?: CommitSelection) {
  if (item.resolution === CreditCardReconciliationItemResolution.PENDING) return true;
  // Previously confirmed projections can acquire a financial occurrence only
  // when the user explicitly authorizes the same saved target.
  if (item.resolution !== CreditCardReconciliationItemResolution.LINKED_FIXED ||
      item.resolutionData?.mode === 'MATERIALIZED_FIXED' || selection?.action !== 'LINK_FIXED' ||
      !selection.applyStatementAmount || !selection.occurrenceKey) return false;
  const savedKey = item.resolutionData?.occurrenceKey ?? manualFixedTarget(item)?.occurrenceKey;
  return savedKey === selection.occurrenceKey;
}

function claimedFixedOccurrences(items: any[], preview: ReconciliationPreviewResult) {
  const currentById = new Map(preview.items.map(item => [item.id, item]));
  const owners = new Map<string, string | null>();
  for (const item of items) {
    if (item.resolution !== CreditCardReconciliationItemResolution.LINKED_FIXED) continue;
    let key = item.resolutionData?.occurrenceKey ?? manualFixedTarget(item)?.occurrenceKey;
    if (typeof key !== 'string') {
      // An older resolution can still reserve the unique projected match, even
      // if its snapshot is insufficient to authorize a financial confirmation.
      const matches = currentById.get(item.sourceItemId)?.matchedTransactions.filter(match => match.matchSource === 'PROJECTED_FIXED');
      key = matches?.length === 1 ? matches[0].occurrenceKey : null;
    }
    if (typeof key === 'string') owners.set(key, owners.has(key) ? null : item.sourceItemId);
  }
  return owners;
}

function getAutomaticLinkedFixedResolution(
  item: ReconciliationPreviewItem,
  matchKeyUsage: Map<string, number>
) {
  const uniqueMatch = item.matchedTransactions.length === 1
    ? item.matchedTransactions[0]
    : null;

  if (
    item.status !== 'OK' ||
    uniqueMatch?.matchSource !== 'PROJECTED_FIXED' ||
    !uniqueMatch.fixedTemplateId ||
    matchKeyUsage.get(uniqueMatch.matchKey) !== 1
  ) {
    return null;
  }

  return {
    resolution: CreditCardReconciliationItemResolution.LINKED_FIXED,
    resolutionData: asJson({
      mode: 'PROJECTED_MATCH',
      reason: item.reason,
      matchKey: uniqueMatch.matchKey,
      fixedTemplateId: uniqueMatch.fixedTemplateId,
      occurrenceKey: uniqueMatch.occurrenceKey
    })
  };
}

function buildInitialItemRecords(
  preview: ReconciliationPreviewResult,
  userId: number
) {
  if (preview.statement.sourceType === 'OPEN_FINANCE') return buildPersistedItemRecords(preview);
  const resolvedAt = new Date();
  const matchKeyUsage = buildMatchKeyUsage(preview.items);

  return buildPersistedItemRecords(preview).map((record, index) => {
    const automaticResolution = getAutomaticLinkedFixedResolution(
      preview.items[index]!,
      matchKeyUsage
    );
    return automaticResolution
      ? {
          ...record,
          ...automaticResolution,
          resolvedAt,
          resolvedBy: userId
        }
      : record;
  });
}

async function createAutomaticResolutionEvents(
  tx: Prisma.TransactionClient,
  sessionId: number,
  userId: number,
  itemRecords: ReturnType<typeof buildInitialItemRecords>
) {
  const automaticItems = itemRecords.filter(
    (item) =>
      'resolution' in item &&
      item.resolution === CreditCardReconciliationItemResolution.LINKED_FIXED
  );
  if (automaticItems.length === 0) {
    return;
  }

  const persistedItems = await tx.creditCardReconciliationItem.findMany({
    where: {
      sessionId,
      sourceItemId: { in: automaticItems.map((item) => item.sourceItemId) }
    },
    select: { id: true, sourceItemId: true, resolutionData: true }
  });

  await tx.creditCardReconciliationEvent.createMany({
    data: persistedItems.map((item) => ({
      sessionId,
      itemId: item.id,
      userId,
      action: 'AUTO_LINK_FIXED',
      details: item.resolutionData ?? Prisma.DbNull
    }))
  });
}

function isLiveMutation(session: { activeMutationToken: string | null; activeMutationAt: Date | null }) {
  return Boolean(
    session.activeMutationToken &&
      session.activeMutationAt &&
      session.activeMutationAt.getTime() > Date.now() - ACTIVE_MUTATION_TTL_MS
  );
}

function staleMutationCutoff() {
  return new Date(Date.now() - ACTIVE_MUTATION_TTL_MS);
}

function assertExpectedRevision(
  session: { id: number; revision: number },
  expectedRevision: number
) {
  if (session.revision !== expectedRevision) {
    throw new CreditCardReconciliationSessionError(
      'A conciliacao mudou durante a operacao. Atualize a tela e tente novamente.',
      'REVISION_CONFLICT',
      409,
      { currentRevision: session.revision, currentSessionId: session.id }
    );
  }
}

function assertNoLiveMutation(session: {
  id: number;
  revision: number;
  activeMutationToken: string | null;
  activeMutationAt: Date | null;
}) {
  if (isLiveMutation(session)) {
    throw new CreditCardReconciliationSessionError(
      'Outra alteracao desta conciliacao ainda esta em andamento.',
      'MUTATION_IN_PROGRESS',
      409,
      { currentRevision: session.revision, currentSessionId: session.id }
    );
  }
}

function revisionCasWhere(sessionId: number, expectedRevision: number) {
  return {
    id: sessionId,
    revision: expectedRevision,
    OR: [
      { activeMutationToken: null },
      { activeMutationAt: null },
      { activeMutationAt: { lte: staleMutationCutoff() } }
    ]
  };
}

async function ensureCreditCardAccount(
  db: Prisma.TransactionClient | PrismaClient,
  context: CreditCardReconciliationSessionContext,
  requireActive: boolean
) {
  const account = await db.financialAccount.findFirst({
    where: {
      id: context.accountId,
      companyId: context.companyId,
      type: AccountType.CREDIT_CARD
    },
    select: {
      id: true,
      companyId: true,
      isActive: true
    }
  });

  if (!account) {
    throw new CreditCardReconciliationSessionError(
      'Cartao de credito nao encontrado',
      'RECONCILIATION_SESSION_NOT_FOUND',
      404
    );
  }

  if (requireActive && !account.isActive) {
    throw new CreditCardReconciliationSessionError(
      'Cartao de credito inativo',
      'ACCOUNT_INACTIVE',
      409
    );
  }

  return account;
}

async function ensureTargetInvoiceIsNotPaid(
  db: Prisma.TransactionClient | PrismaClient,
  accountId: number,
  referenceYear: number,
  referenceMonth: number
) {
  const invoice = await db.creditCardInvoice.findUnique({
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
      paymentTransaction: {
        select: { status: true }
      }
    }
  });

  const invoiceIsSettled = Boolean(
    invoice &&
      (
        invoice.status === CreditCardInvoiceStatus.PAID ||
        invoice.settlementType !== null ||
        invoice.paymentTransaction?.status === TransactionStatus.COMPLETED
      )
  );
  if (invoiceIsSettled) {
    throw new CreditCardReconciliationSessionError(
      'Faturas liquidadas nao podem ser conciliadas',
      'SESSION_TARGET_PAID',
      409
    );
  }

  return invoice;
}

async function loadScopedSession(
  db: Prisma.TransactionClient | PrismaClient,
  context: CreditCardReconciliationSessionContext,
  sessionId: number
) {
  const session = await db.creditCardReconciliationSession.findFirst({
    where: {
      id: sessionId,
      accountId: context.accountId,
      account: {
        companyId: context.companyId,
        type: AccountType.CREDIT_CARD
      }
    }
  });

  if (!session) {
    throw new CreditCardReconciliationSessionError(
      'Sessao de conciliacao de cartao nao encontrada',
      'RECONCILIATION_SESSION_NOT_FOUND',
      404
    );
  }

  checkSessionOwner(context, session);
  return session;
}

async function ensureMutationTarget(
  db: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  session: { referenceYear: number; referenceMonth: number }
) {
  await ensureCreditCardAccount(db, context, true);
  await ensureTargetInvoiceIsNotPaid(
    db,
    context.accountId,
    session.referenceYear,
    session.referenceMonth
  );
}

async function lockSessionEvidence(
  db: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  session: { referenceYear: number; referenceMonth: number }
) {
  // Financial writers explicitly take an UPDATE-strength account lock, while
  // recurring-template FK checks only need KEY SHARE. NO KEY UPDATE therefore
  // preserves financial serialization without deadlocking a template update
  // that already owns its RecurringTransaction row.
  const lockedAccounts = await db.$queryRaw<Array<{ id: number }>>`
    SELECT id
    FROM "FinancialAccount"
    WHERE id = ${context.accountId}
    FOR NO KEY UPDATE
  `;
  if (lockedAccounts.length === 0) {
    throw new CreditCardReconciliationSessionError(
      'Cartao de credito nao encontrado',
      'RECONCILIATION_SESSION_NOT_FOUND',
      404
    );
  }

  // Reset is allowed for an inactive card, but the locked account must still
  // belong to the authenticated tenant and remain a credit-card account.
  await ensureCreditCardAccount(db, context, false);

  await db.$queryRaw<Array<{ id: number }>>`
    SELECT id
    FROM "CreditCardInvoice"
    WHERE "accountId" = ${context.accountId}
      AND "referenceYear" = ${session.referenceYear}
      AND "referenceMonth" = ${session.referenceMonth}
    FOR UPDATE
  `;
}

async function lockMutationTarget(
  db: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  session: { referenceYear: number; referenceMonth: number }
) {
  await lockSessionEvidence(db, context, session);

  await ensureMutationTarget(db, context, session);
}

function sessionDto(session: any) {
  return {
    id: session.id,
    accountId: session.accountId,
    referenceYear: session.referenceYear,
    referenceMonth: session.referenceMonth,
    sourceType: session.sourceType,
    fileName: session.fileName,
    fileHash: session.fileHash,
    status: session.status,
    revision: session.revision,
    parserVersion: session.parserVersion,
    createdBy: session.createdBy,
    updatedBy: session.updatedBy,
    completedAt: session.completedAt,
    completedBy: session.completedBy,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt
  };
}

function progressDto(items: any[], previewItems: ReconciliationPreviewItem[]) {
  const previewBySourceId = new Map(previewItems.map((item) => [item.id, item]));
  const isTerminal = (item: any) => {
    const currentItem = previewBySourceId.get(item.sourceItemId);
    return (
      (currentItem?.canImport === false && !currentItem.canImportAsCredit) ||
      item.resolution !== CreditCardReconciliationItemResolution.PENDING
    );
  };
  const count = (resolution: CreditCardReconciliationItemResolution) =>
    items.filter((item) => item.resolution === resolution).length;

  return {
    totalCount: items.length,
    resolvedCount: items.filter(isTerminal).length,
    pendingCount: items.filter((item) => !isTerminal(item)).length,
    importedCount: count(CreditCardReconciliationItemResolution.IMPORTED),
    linkedFixedCount: count(CreditCardReconciliationItemResolution.LINKED_FIXED),
    confirmedExistingCount: count(CreditCardReconciliationItemResolution.CONFIRMED_EXISTING),
    ignoredCount: count(CreditCardReconciliationItemResolution.IGNORED)
  };
}

function getPersistedCategorySuggestions(items: any[]) {
  return Object.fromEntries(
    items.map((item) => {
      const snapshot = item.snapshot as unknown as ReconciliationPreviewItem;
      return [item.sourceItemId, snapshot.categorySuggestion];
    })
  );
}

async function rebuildPersistedSessionPreview(
  context: CreditCardReconciliationSessionContext,
  session: any,
  items: any[],
  existingTx?: Prisma.TransactionClient
) {
  return CreditCardStatementReconciliationService.buildPreview({
    accountId: context.accountId,
    companyId: context.companyId,
    sourceType: session.sourceType as CreditCardReconciliationSourceType,
    targetReferenceYear: session.referenceYear,
    targetReferenceMonth: session.referenceMonth,
    fileBase64: Buffer.from(session.fileData).toString('base64'),
    fileName: session.fileName,
    categorySuggestionsByItemId: getPersistedCategorySuggestions(items),
    manualFixedByItemId: new Map(items.flatMap(item => {
      const target = manualFixedTarget(item);
      return target ? [[item.sourceItemId, target.matchKey] as [string, string]] : [];
    })),
    existingTx
  });
}

function assertPersistedPreviewIdentity(
  session: { id: number; revision: number; parserVersion: number },
  items: any[],
  preview: ReconciliationPreviewResult
) {
  const persistedBySourceId = new Map(
    items.map((item) => [item.sourceItemId, item])
  );
  const persistedSnapshots = items.map((item) => ({
    ...(item.snapshot as unknown as ItemIdentitySnapshot),
    id: item.sourceItemId
  }));
  const currentStableIdentityBySourceId = new Map(
    buildItemIdentityRecords(preview.items, stableItemIdentitySeed)
      .map((item) => [item.sourceItemId, item.identityKey])
  );
  const persistedStableIdentityBySourceId = new Map(
    buildItemIdentityRecords(persistedSnapshots, stableItemIdentitySeed)
      .map((item) => [item.sourceItemId, item.identityKey])
  );
  const persistedStoredIdentityBySourceId = new Map(
    buildItemIdentityRecords(
      persistedSnapshots,
      session.parserVersion >= PARSER_VERSION
        ? stableItemIdentitySeed
        : (item) => Object.prototype.hasOwnProperty.call(item, 'canImportAsCredit')
          ? transitionalCreditItemIdentitySeed(item)
          : legacyItemIdentitySeed(item)
    ).map((item) => [item.sourceItemId, item.identityKey])
  );

  if (
    preview.items.length !== items.length ||
    preview.items.some((item) => !persistedBySourceId.has(item.id)) ||
    items.some(
      (item) =>
        persistedStoredIdentityBySourceId.get(item.sourceItemId) !== item.identityKey ||
        persistedStableIdentityBySourceId.get(item.sourceItemId) !==
          currentStableIdentityBySourceId.get(item.sourceItemId)
    )
  ) {
    throw new CreditCardReconciliationSessionError(
      'O arquivo salvo nao corresponde mais ao snapshot persistido da conciliacao',
      'SESSION_SNAPSHOT_MISMATCH',
      409,
      { currentRevision: session.revision, currentSessionId: session.id }
    );
  }

  return persistedBySourceId;
}

async function loadWorkspaceSession(
  tx: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  sessionId: number
) {
  const session = await tx.creditCardReconciliationSession.findFirst({
    where: {
      id: sessionId,
      accountId: context.accountId,
      account: {
        companyId: context.companyId,
        type: AccountType.CREDIT_CARD
      }
    },
    include: {
      items: {
        include: {
          transactions: {
            include: {
              transaction: {
                select: {
                  id: true,
                  companyId: true,
                  fromAccountId: true,
                  toAccountId: true,
                  type: true,
                  creditCardCreditKind: true,
                  status: true,
                  archivedAt: true,
                  isExternalCreditCardSettlement: true,
                  installmentNumber: true,
                  totalInstallments: true,
                  recurringTransactionId: true,
                  occurrenceKey: true,
                  amount: true,
                  date: true,
                  creditCardInvoice: {
                    select: {
                      accountId: true,
                      referenceYear: true,
                      referenceMonth: true
                    }
                  }
                }
              }
            },
            orderBy: { id: 'asc' }
          }
        },
        orderBy: { position: 'asc' }
      },
      events: {
        include: {
          item: {
            select: { sourceItemId: true }
          }
        },
        orderBy: { createdAt: 'desc' },
        take: 100
      }
    }
  });
  checkSessionOwner(context, session);
  return session;
}

async function lockPreviewEvidenceRows(
  tx: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  preview: ReconciliationPreviewResult,
  persistedItems: any[],
  selections: CommitSelection[] = []
) {
  const transactionIds = Array.from(new Set([
    ...preview.items.flatMap((item) =>
      item.matchedTransactions.flatMap((match) =>
        match.matchSource === 'TRANSACTION' && match.id !== null ? [match.id] : []
      )
    ),
    ...persistedItems.flatMap((item) =>
      item.transactions?.flatMap((link: any) =>
        typeof link.transactionId === 'number' ? [link.transactionId] : []
      ) || []
    )
  ])).sort((left, right) => left - right);
  const recurringTransactionIds = Array.from(new Set([
    ...selections.flatMap(item => item.action === 'LINK_FIXED' && item.fixedTemplateId ? [item.fixedTemplateId] : []),
    ...persistedItems.flatMap(item => item.resolution === 'LINKED_FIXED' && typeof item.resolutionData?.fixedTemplateId === 'number'
      ? [item.resolutionData.fixedTemplateId as number] : []),
    ...preview.items.flatMap((item) =>
      item.matchedTransactions.flatMap((match) =>
        match.matchSource === 'PROJECTED_FIXED' && match.fixedTemplateId !== null
          ? [match.fixedTemplateId]
          : []
      )
    )
  ])).sort((left, right) => left - right);

  // Lock order is account -> invoice -> recurring templates -> financial
  // candidates. Deleting a recurring template can reach financial rows through
  // the recurringTransactionId ON DELETE SET NULL FK, so taking recurring rows
  // first avoids the reverse recurring -> financial lock order. Financial
  // writers acquire the account with NOWAIT after their own row and therefore
  // fail/release instead of waiting on our account lock.
  if (recurringTransactionIds.length > 0) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id
      FROM "RecurringTransaction"
      WHERE id IN (${Prisma.join(recurringTransactionIds)})
        AND "companyId" = ${context.companyId} AND "fromAccountId" = ${context.accountId}
      ORDER BY id
      FOR UPDATE
    `);
  }
  if (transactionIds.length > 0) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id
      FROM "FinancialTransaction"
      WHERE id IN (${Prisma.join(transactionIds)})
      ORDER BY id
      FOR UPDATE
    `);
  }
}

async function buildWorkspace(
  context: CreditCardReconciliationSessionContext,
  sessionId: number,
  allowInvalidation = true
) {
  const attempt = await prisma.$transaction(async (tx) => {
    const scoped = await loadScopedSession(tx, context, sessionId);
    let canInvalidate = allowInvalidation;
    try {
      await lockMutationTarget(tx, context, scoped);
    } catch (error) {
      if (
        error instanceof CreditCardReconciliationSessionError &&
        (error.code === 'SESSION_TARGET_PAID' || error.code === 'ACCOUNT_INACTIVE')
      ) {
        // lockMutationTarget acquires the evidence locks before validating
        // mutability. Keep serving a consistent read, but do not mutate a paid
        // target or inactive card as part of a workspace refresh.
        canInvalidate = false;
      } else {
        throw error;
      }
    }

    const initialSession = await loadWorkspaceSession(tx, context, sessionId);
    if (!initialSession) {
      throw new CreditCardReconciliationSessionError(
        'Sessao de conciliacao de cartao nao encontrada',
        'RECONCILIATION_SESSION_NOT_FOUND',
        404
      );
    }

    const initialPreview = await rebuildPersistedSessionPreview(
      context,
      initialSession,
      initialSession.items,
      tx
    );
    await lockPreviewEvidenceRows(tx, context, initialPreview, initialSession.items);

    // A writer may have held a candidate/template row before we acquired its
    // evidence lock. Reload every durable input and rebuild the classification
    // only after those row locks are ours.
    const session = await loadWorkspaceSession(tx, context, sessionId);
    if (!session) {
      throw new CreditCardReconciliationSessionError(
        'Sessao de conciliacao de cartao nao encontrada',
        'RECONCILIATION_SESSION_NOT_FOUND',
        404
      );
    }
    const preview = await rebuildPersistedSessionPreview(
      context,
      session,
      session.items,
      tx
    );
    const persistedBySourceId = assertPersistedPreviewIdentity(
      session,
      session.items,
      preview
    );
    if (canInvalidate && await invalidateStaleResolutions(tx, context, session, preview)) {
      return { invalidated: true as const };
    }

    const previous = await previousDecisions(tx, context.companyId, session, preview.items);
    const availableMatchKeys = new Set<string>();
    const workspacePreview = await projectPreviewForWorkspace(
      context,
      session,
      preview,
      tx,
      (itemId, key) => {
        if (!previous.has(itemId)) availableMatchKeys.add(key);
      }
    );
    return {
      invalidated: false as const,
      previous,
      availableMatchKeys,
      session,
      persistedBySourceId,
      workspacePreview
    };
  }, {
    timeout: 120000,
    maxWait: 10000
  });

  if (attempt.invalidated) {
    return buildWorkspace(context, sessionId, false);
  }

  const { session, persistedBySourceId, workspacePreview } = attempt;
  // Description history depends on the viewer's access. Keep it out of shared session snapshots.
  const items = await addReconciliationDescriptionSuggestions(workspacePreview.items, {
    companyId: context.companyId, userId: context.userId
  }, attempt.availableMatchKeys);

  return {
    session: sessionDto(session),
    preview: {
      ...workspacePreview,
      items: items.map((item) => {
        const persisted = persistedBySourceId.get(item.id)!;
        const terminal =
          (item.canImport === false && !item.canImportAsCredit) ||
          persisted.resolution !== CreditCardReconciliationItemResolution.PENDING;

        return {
          ...item,
          previousDecision: terminal ? undefined : attempt.previous.get(item.id)?.view,
          progress: {
            itemId: persisted.sourceItemId,
            identityKey: persisted.identityKey,
            resolution: persisted.resolution,
            resolutionData: persisted.resolutionData,
            transactionIds: persisted.transactions
              .map((link: any) => link.transactionId)
              .filter((id: number | null): id is number => id !== null),
            terminal,
            resolvedAt: persisted.resolvedAt,
            resolvedBy: persisted.resolvedBy
          }
        };
      })
    },
    progress: progressDto(session.items, workspacePreview.items),
    events: session.events.reverse().map((event) => ({
      id: event.id,
      itemId: event.item?.sourceItemId || null,
      userId: event.userId,
      action: event.action,
      details: event.details,
      createdAt: event.createdAt
    }))
  };
}

function isOperationalTargetTransaction(
  transaction: any,
  context: CreditCardReconciliationSessionContext,
  session: { referenceYear: number; referenceMonth: number }
) {
  return Boolean(
    transaction &&
      transaction.companyId === context.companyId &&
      (
        (
          transaction.fromAccountId === context.accountId &&
          transaction.type === TransactionType.EXPENSE
        ) ||
        (
          transaction.toAccountId === context.accountId &&
          transaction.type === TransactionType.INCOME &&
          transaction.creditCardCreditKind
        )
      ) &&
      transaction.status !== TransactionStatus.CANCELED &&
      !transaction.archivedAt &&
      !transaction.isExternalCreditCardSettlement &&
      transaction.creditCardInvoice?.accountId === context.accountId &&
      transaction.creditCardInvoice?.referenceYear === session.referenceYear &&
      transaction.creditCardInvoice?.referenceMonth === session.referenceMonth
  );
}

function hasStableFinancialIdentity(link: any) {
  if (!link.transaction) {
    return false;
  }

  const snapshot = link.transactionSnapshot as any;
  const snapshotAmount = snapshot?.amount === undefined || snapshot?.amount === null
    ? null
    : String(snapshot.amount);
  const currentAmount = String(link.transaction.amount);
  const snapshotDate = snapshot?.date ? new Date(snapshot.date).toISOString() : null;
  const currentDate = link.transaction.date
    ? new Date(link.transaction.date).toISOString()
    : null;

  return (
    snapshotAmount === currentAmount &&
    snapshotDate === currentDate &&
    (snapshot?.installmentNumber ?? null) === (link.transaction.installmentNumber ?? null) &&
    (snapshot?.totalInstallments ?? null) === (link.transaction.totalInstallments ?? null)
  );
}

function getAutomaticExistingCandidates(preview: ReconciliationPreviewResult) {
  if (preview.statement.sourceType === 'OPEN_FINANCE') return [];
  const matchKeyUsage = buildMatchKeyUsage(preview.items);

  return preview.items.flatMap((item) => {
    const match = item.matchedTransactions.length === 1
      ? item.matchedTransactions[0]
      : null;

    if (
      item.status !== 'OK' ||
      item.reason !== 'EXACT' ||
      match?.matchSource !== 'TRANSACTION' ||
      match.id === null ||
      matchKeyUsage.get(match.matchKey) !== 1
    ) {
      return [];
    }

    return [{ item, match, transactionId: match.id }];
  });
}

function matchesCurrentFinancialIdentity(
  transaction: any,
  match: ReconciliationPreviewItem['matchedTransactions'][number]
) {
  return (
    String(transaction.amount) === String(match.amount) &&
    new Date(transaction.date).toISOString() === new Date(match.date).toISOString() &&
    (transaction.installmentNumber ?? null) === (match.installmentNumber ?? null) &&
    (transaction.totalInstallments ?? null) === (match.totalInstallments ?? null)
  );
}

async function persistAutomaticExistingMatches(
  tx: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  session: { id: number; referenceYear: number; referenceMonth: number },
  preview: ReconciliationPreviewResult
) {
  const candidates = getAutomaticExistingCandidates(preview);
  if (candidates.length === 0) {
    return;
  }

  const transactionIds = candidates.map((candidate) => candidate.transactionId);
  await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id
    FROM "FinancialTransaction"
    WHERE id IN (${Prisma.join(transactionIds)})
    FOR UPDATE
  `;
  const transactions = await tx.financialTransaction.findMany({
    where: { id: { in: transactionIds } },
    include: {
      creditCardInvoice: {
        select: {
          accountId: true,
          referenceYear: true,
          referenceMonth: true
        }
      }
    }
  });
  const persistedItems = await tx.creditCardReconciliationItem.findMany({
    where: {
      sessionId: session.id,
      sourceItemId: { in: candidates.map((candidate) => candidate.item.id) }
    },
    select: { id: true, sourceItemId: true }
  });
  const transactionById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const persistedBySourceId = new Map(
    persistedItems.map((item) => [item.sourceItemId, item])
  );

  for (const candidate of candidates) {
    const transaction = transactionById.get(candidate.transactionId);
    const persistedItem = persistedBySourceId.get(candidate.item.id);
    if (
      !transaction ||
      !persistedItem ||
      !isOperationalTargetTransaction(transaction, context, session) ||
      !matchesCurrentFinancialIdentity(transaction, candidate.match)
    ) {
      continue;
    }

    // A claim can race with session creation/replacement. `skipDuplicates`
    // turns both the per-item and reverse transaction uniqueness constraints
    // into a safe no-op instead of aborting the whole reconciliation start.
    const claimed = await tx.creditCardReconciliationItemTransaction.createMany({
      data: [{
        itemId: persistedItem.id,
        transactionId: transaction.id,
        transactionSnapshot: asJson(transaction)
      }],
      skipDuplicates: true
    });
    if (claimed.count !== 1) {
      continue;
    }

    const resolvedAt = new Date();
    const resolved = await tx.creditCardReconciliationItem.updateMany({
      where: {
        id: persistedItem.id,
        sessionId: session.id,
        resolution: CreditCardReconciliationItemResolution.PENDING
      },
      data: {
        resolution: CreditCardReconciliationItemResolution.CONFIRMED_EXISTING,
        resolutionData: asJson({
          mode: 'AUTO_EXACT',
          reason: candidate.item.reason,
          matchKey: candidate.match.matchKey,
          transactionId: transaction.id,
          transactionIds: [transaction.id]
        }),
        resolvedAt,
        resolvedBy: context.userId
      }
    });
    if (resolved.count !== 1) {
      await tx.creditCardReconciliationItemTransaction.deleteMany({
        where: {
          itemId: persistedItem.id,
          transactionId: transaction.id
        }
      });
      continue;
    }

    await tx.creditCardReconciliationEvent.create({
      data: {
        sessionId: session.id,
        itemId: persistedItem.id,
        userId: context.userId,
        action: 'AUTO_CONFIRM_EXISTING',
        details: asJson({
          mode: 'AUTO_EXACT',
          reason: candidate.item.reason,
          matchKey: candidate.match.matchKey,
          transactionId: transaction.id,
          transactionIds: [transaction.id]
        })
      }
    });
  }
}

function getAutomaticMatchSuppression(value: unknown): AutomaticMatchSuppression | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const candidate = value as Partial<AutomaticMatchSuppression>;
  if (
    candidate.mode !== 'AUTO_MATCH_SUPPRESSED' ||
    (candidate.suppressedResolution !== 'CONFIRMED_EXISTING' &&
      candidate.suppressedResolution !== 'LINKED_FIXED')
  ) {
    return null;
  }

  return {
    mode: 'AUTO_MATCH_SUPPRESSED',
    suppressedResolution: candidate.suppressedResolution,
    matchKey: typeof candidate.matchKey === 'string' ? candidate.matchKey : null,
    transactionId: typeof candidate.transactionId === 'number' ? candidate.transactionId : null,
    transactionIds: Array.isArray(candidate.transactionIds)
      ? candidate.transactionIds.filter((id): id is number => typeof id === 'number')
      : [],
    fixedTemplateId: typeof candidate.fixedTemplateId === 'number'
      ? candidate.fixedTemplateId
      : null,
    occurrenceKey: typeof candidate.occurrenceKey === 'string' ? candidate.occurrenceKey : null
  };
}

function isSuppressedAutomaticMatch(
  item: ReconciliationPreviewItem,
  suppression: AutomaticMatchSuppression
) {
  if (suppression.suppressedResolution === 'CONFIRMED_EXISTING') {
    return item.matchedTransactions.some((match) =>
      match.matchSource === 'TRANSACTION' &&
      (
        (match.id !== null && (
          match.id === suppression.transactionId ||
          suppression.transactionIds.includes(match.id)
        )) ||
        (Boolean(suppression.matchKey) && match.matchKey === suppression.matchKey)
      )
    );
  }

  if (suppression.transactionId !== null && item.matchedTransactions.some(match =>
    match.matchSource === 'TRANSACTION' && match.id === suppression.transactionId)) return true;

  return item.matchedTransactions.some((match) =>
    match.matchSource === 'PROJECTED_FIXED' &&
    (
      (Boolean(suppression.matchKey) && match.matchKey === suppression.matchKey) ||
      (
        suppression.fixedTemplateId !== null &&
        match.fixedTemplateId === suppression.fixedTemplateId &&
        (
          !suppression.occurrenceKey ||
          match.occurrenceKey === suppression.occurrenceKey
        )
      )
    )
  ) || (
    !suppression.matchKey &&
    suppression.fixedTemplateId === null &&
    item.matchedTransactions.some((match) => match.matchSource === 'PROJECTED_FIXED')
  );
}

function buildProjectedPreviewSummary(items: ReconciliationPreviewItem[]) {
  const byStatus = (status: ReconciliationPreviewItem['status']) =>
    items.filter((item) => item.status === status);
  const sum = (entries: ReconciliationPreviewItem[]) => entries.reduce(
    (total, item) => total.plus(new Prisma.Decimal(item.signedAmount)),
    new Prisma.Decimal(0)
  ).toString();
  const okItems = byStatus('OK');
  const similarItems = byStatus('SIMILAR');
  const pendingItems = byStatus('PENDING');
  const notImportableItems = byStatus('NOT_IMPORTABLE');
  const importableItems = items.filter((item) => item.canImport);

  return {
    totalItems: items.length,
    okCount: okItems.length,
    similarCount: similarItems.length,
    pendingCount: pendingItems.length,
    notImportableCount: notImportableItems.length,
    importableCount: importableItems.length,
    importableAmount: sum(importableItems),
    okAmount: sum(okItems),
    similarAmount: sum(similarItems),
    pendingAmount: sum(pendingItems),
    notImportableAmount: sum(notImportableItems)
  };
}

async function projectPreviewForWorkspace(
  context: CreditCardReconciliationSessionContext,
  session: any,
  preview: ReconciliationPreviewResult,
  existingTx?: Prisma.TransactionClient,
  onAvailableMatch?: (itemId: string, key: string) => void
): Promise<ReconciliationPreviewResult> {
  const db = existingTx ?? prisma;
  const transactionIds = Array.from(new Set(
    preview.items.flatMap((item) => item.matchedTransactions.flatMap((match) =>
      match.matchSource === 'TRANSACTION' && match.id !== null ? [match.id] : []
    ))
  ));
  const [transactions, claims] = transactionIds.length > 0
    ? await Promise.all([
        db.financialTransaction.findMany({
          where: { id: { in: transactionIds } },
          include: {
            creditCardInvoice: {
              select: {
                accountId: true,
                referenceYear: true,
                referenceMonth: true
              }
            }
          }
        }),
        db.creditCardReconciliationItemTransaction.findMany({
          where: { transactionId: { in: transactionIds } },
          select: { itemId: true, transactionId: true }
        })
      ])
    : [[], []];
  const transactionById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const claimsByTransactionId = new Map<number, number[]>();
  for (const claim of claims) {
    if (claim.transactionId === null) {
      continue;
    }
    claimsByTransactionId.set(
      claim.transactionId,
      [...(claimsByTransactionId.get(claim.transactionId) || []), claim.itemId]
    );
  }
  const persistedBySourceId = new Map(
    session.items.map((item: any) => [item.sourceItemId, item])
  );
  const matchKeyUsage = buildMatchKeyUsage(preview.items);

  const items = preview.items.map((item) => {
    const persisted = persistedBySourceId.get(item.id) as any;
    const suppression = persisted?.resolution === CreditCardReconciliationItemResolution.PENDING
      ? getAutomaticMatchSuppression(persisted.resolutionData)
      : null;
    if (suppression && isSuppressedAutomaticMatch(item, suppression)) {
      return {
        ...item,
        status: 'PENDING' as const,
        operationalMatchState: 'SUPPRESSED' as const
      };
    }

    if (persisted?.resolution === 'LINKED_FIXED' && persisted.resolutionData?.mode === 'MATERIALIZED_FIXED') {
      return item;
    }

    if (item.status !== 'OK') {
      // Reuse the current claims and invoice scope for viewer-only recommendations.
      // Neither the proposal nor the viewer's history belongs in the persisted snapshot.
      if (onAvailableMatch && item.status === 'SIMILAR' && !suppression &&
          persisted?.resolution === CreditCardReconciliationItemResolution.PENDING) {
        for (const match of item.matchedTransactions) {
          if (match.id === null || claimsByTransactionId.has(match.id) || matchKeyUsage.get(match.matchKey) !== 1) continue;
          const transaction = transactionById.get(match.id);
          if (isOperationalTargetTransaction(transaction, context, session) && matchesCurrentFinancialIdentity(transaction, match)) {
            onAvailableMatch(item.id, match.matchKey);
          }
        }
      }
      return item;
    }

    const match = item.matchedTransactions.length === 1
      ? item.matchedTransactions[0]
      : null;
    if (!match || matchKeyUsage.get(match.matchKey) !== 1) {
      return {
        ...item,
        status: 'SIMILAR' as const,
        reason: 'AMBIGUOUS_EXACT' as const,
        operationalMatchState: 'REVERSE_AMBIGUOUS' as const
      };
    }

    if (match.matchSource === 'PROJECTED_FIXED') {
      return persisted?.resolution === CreditCardReconciliationItemResolution.PENDING
        ? {
            ...item,
            status: 'SIMILAR' as const,
            operationalMatchState: 'UNCONFIRMED' as const
          }
        : item;
    }

    const transaction = match.id === null ? null : transactionById.get(match.id);
    const claimedByAnotherItem = match.id !== null && (
      claimsByTransactionId.get(match.id) || []
    ).some((itemId) => itemId !== persisted?.id);
    if (!transaction || !isOperationalTargetTransaction(transaction, context, session)) {
      return {
        ...item,
        status: 'SIMILAR' as const,
        operationalMatchState: 'OUT_OF_SCOPE' as const
      };
    }
    if (!matchesCurrentFinancialIdentity(transaction, match)) {
      return {
        ...item,
        status: 'SIMILAR' as const,
        operationalMatchState: 'IDENTITY_CHANGED' as const
      };
    }
    if (claimedByAnotherItem) {
      return {
        ...item,
        status: 'SIMILAR' as const,
        operationalMatchState: 'CLAIMED' as const
      };
    }

    return persisted?.resolution === CreditCardReconciliationItemResolution.PENDING
      ? {
          ...item,
          status: 'SIMILAR' as const,
          operationalMatchState: 'UNCONFIRMED' as const
        }
      : item;
  });

  return {
    ...preview,
    summary: buildProjectedPreviewSummary(items),
    items
  };
}

function buildCommitOverrideFingerprint(
  rawItem: ReconciliationPreviewItem,
  projectedItem: ReconciliationPreviewItem
) {
  const matches = rawItem.matchedTransactions
    .map((match) => ({
      matchKey: match.matchKey,
      matchSource: match.matchSource,
      id: match.id,
      fixedTemplateId: match.fixedTemplateId,
      occurrenceKey: match.occurrenceKey,
      amount: match.amount,
      date: match.date,
      status: match.status,
      installmentNumber: match.installmentNumber,
      totalInstallments: match.totalInstallments,
      invoiceReference: match.invoiceReference,
      invoiceStatus: match.invoiceStatus
    }))
    .sort((left, right) => left.matchKey.localeCompare(right.matchKey));

  return sha256(JSON.stringify({
    rawStatus: rawItem.status,
    rawReason: rawItem.reason,
    projectedStatus: projectedItem.status,
    projectedReason: projectedItem.reason,
    operationalMatchState: projectedItem.operationalMatchState || null,
    canImport: projectedItem.canImport,
    canImportAsCredit: projectedItem.canImportAsCredit,
    matches
  }));
}

function buildCommitOverrideEligibility(
  selectedItems: CommitSelection[],
  persistedItems: any[],
  rawPreview: ReconciliationPreviewResult,
  projectedPreview: ReconciliationPreviewResult
): CommitOverrideEligibility[] {
  const persistedByItemId = new Map(
    persistedItems.map((item) => [item.sourceItemId, item])
  );
  const rawByItemId = new Map(rawPreview.items.map((item) => [item.id, item]));
  const projectedByItemId = new Map(
    projectedPreview.items.map((item) => [item.id, item])
  );

  return selectedItems.map((selected) => {
    const persisted = persistedByItemId.get(selected.itemId);
    const raw = rawByItemId.get(selected.itemId);
    const projected = projectedByItemId.get(selected.itemId);
    if (!persisted || !raw || !projected) {
      throw new Error('Um ou mais itens nao pertencem a esta conciliacao');
    }

    const action = selected.action || 'IMPORT';
    const suppression = getAutomaticMatchSuppression(persisted.resolutionData);
    const rawWouldBeRejectedAsDuplicate =
      raw.status === 'OK' || raw.reason === 'AMBIGUOUS_EXACT';

    return {
      itemId: selected.itemId,
      fingerprint: buildCommitOverrideFingerprint(raw, projected),
      forceImport:
        action === 'IMPORT' &&
        rawPreview.statement.sourceType !== 'OPEN_FINANCE' &&
        projected.canImport &&
        projected.status !== 'OK' &&
        rawWouldBeRejectedAsDuplicate,
      forceLinkFixed:
        action === 'LINK_FIXED' &&
        raw.reason === 'MAPPED_FIXED' &&
        projected.operationalMatchState === 'SUPPRESSED' &&
        suppression?.suppressedResolution === 'LINKED_FIXED',
      completeMappedFixed:
        action === 'LINK_FIXED' &&
        raw.reason === 'MAPPED_FIXED' &&
        raw.matchedTransactions.some((match) => match.matchSource === 'PROJECTED_FIXED')
    };
  });
}

function staleResolutions(
  context: CreditCardReconciliationSessionContext,
  session: any,
  preview: ReconciliationPreviewResult
) {
  const previewById = new Map(preview.items.map((item) => [item.id, item]));
  const matchKeyUsage = buildMatchKeyUsage(preview.items);
  return session.items.filter((item: any) => {
    if (item.resolution === CreditCardReconciliationItemResolution.CONFIRMED_EXISTING) {
      const resolutionData = item.resolutionData as {
        mode?: string;
        transactionId?: number;
      } | null;

      const baseInvalid =
        item.transactions.length === 0 ||
        item.transactions.some(
          (link: any) =>
            !isOperationalTargetTransaction(link.transaction, context, session) ||
            !hasStableFinancialIdentity(link)
        );
      if (baseInvalid) {
        // Human confirmation protects only against a later classifier change.
        // The persisted link itself must remain present, in scope and financially stable.
        return true;
      }

      if (resolutionData?.mode !== 'AUTO_EXACT') {
        // A human confirmation is an explicit checkpoint. Keep it when only
        // the live classification becomes ambiguous; its durable evidence was
        // already validated by baseInvalid above.
        return false;
      }

      const current = previewById.get(item.sourceItemId);
      const currentMatch = current?.matchedTransactions.length === 1
        ? current.matchedTransactions[0]
        : null;
      const remainsTheSameUniqueExactMatch = Boolean(
        current &&
        current.status === 'OK' &&
        current.reason === 'EXACT' &&
        currentMatch?.matchSource === 'TRANSACTION' &&
        currentMatch.id === resolutionData.transactionId &&
        matchKeyUsage.get(currentMatch.matchKey) === 1
      );

      return !remainsTheSameUniqueExactMatch;
    }

    if (item.resolution === CreditCardReconciliationItemResolution.IMPORTED) {
      const snapshot = item.snapshot as ReconciliationPreviewItem;
      const anchorInstallmentNumber = snapshot.installmentNumber ?? 1;
      return !item.transactions.some((link: any) =>
        isOperationalTargetTransaction(link.transaction, context, session) &&
        hasStableFinancialIdentity(link) &&
        (link.transaction.installmentNumber ?? 1) === anchorInstallmentNumber
      );
    }

    if (item.resolution === CreditCardReconciliationItemResolution.LINKED_FIXED) {
      const current = previewById.get(item.sourceItemId);
      if (item.resolutionData?.mode === 'MATERIALIZED_FIXED') {
        const link = item.transactions.find((entry: any) => entry.transactionId === item.resolutionData.transactionId);
        // A link that preserves a legacy transaction also preserves its missing occurrence key.
        const expectedKey = item.resolutionData.keptCashAmount && link?.transactionSnapshot?.occurrenceKey === null
          ? null : item.resolutionData.occurrenceKey;
        return !link || !isOperationalTargetTransaction(link.transaction, context, session) ||
          !hasStableFinancialIdentity(link) || link.transaction.recurringTransactionId !== item.resolutionData.fixedTemplateId ||
          link.transaction.occurrenceKey !== expectedKey;
      }
      const target = manualFixedTarget(item);
      if (target) {
        return !current?.matchedTransactions.some(match => match.matchKey === target.matchKey);
      }
      const resolutionData = item.resolutionData as { mode?: string } | null;
      const isDuplicatedAutomaticMatch = resolutionData?.mode === 'PROJECTED_MATCH' &&
        current?.matchedTransactions.some((match) =>
          match.matchSource === 'PROJECTED_FIXED' &&
          matchKeyUsage.get(match.matchKey) !== 1
        );
      return !current || !(
        !isDuplicatedAutomaticMatch && (
          current.reason === 'MAPPED_FIXED' ||
          (
            current.status === 'OK' &&
            current.matchedTransactions.some((match) => match.matchSource === 'PROJECTED_FIXED')
          )
        )
      );
    }

    return false;
  });
}

async function invalidateStaleResolutions(
  tx: Prisma.TransactionClient,
  context: CreditCardReconciliationSessionContext,
  session: any,
  preview: ReconciliationPreviewResult
) {
  if (isLiveMutation(session)) return false;
  const invalidItems = staleResolutions(context, session, preview);
  if (invalidItems.length === 0) {
    return false;
  }

  const updated = await tx.creditCardReconciliationSession.updateMany({
    where: revisionCasWhere(session.id, session.revision),
    data: {
      revision: { increment: 1 },
      status: CreditCardReconciliationSessionStatus.OPEN,
      completedAt: null,
      completedBy: null,
      activeMutationToken: null,
      activeMutationAt: null
    }
  });
  if (updated.count !== 1) {
    return false;
  }

  for (const invalidItem of invalidItems) {
    const reset = await tx.creditCardReconciliationItem.updateMany({
      where: {
        id: invalidItem.id,
        sessionId: session.id,
        resolution: invalidItem.resolution
      },
      data: {
        resolution: CreditCardReconciliationItemResolution.PENDING,
        resolutionData: Prisma.DbNull,
        resolvedAt: null,
        resolvedBy: null
      }
    });
    if (reset.count === 0) {
      throw new CreditCardReconciliationSessionError(
        'O andamento da conciliacao mudou durante a reavaliacao',
        'REVISION_CONFLICT',
        409,
        { currentRevision: session.revision, currentSessionId: session.id }
      );
    }
    await tx.creditCardDescriptionHistory.deleteMany({ where: { itemId: invalidItem.id } });
    await tx.creditCardReconciliationItemTransaction.deleteMany({
      where: { itemId: invalidItem.id }
    });
    await tx.creditCardReconciliationEvent.create({
      data: {
        sessionId: session.id,
        itemId: invalidItem.id,
        action: 'INVALIDATE',
        details: asJson({ previousResolution: invalidItem.resolution })
      }
    });
  }

  if (session.status === CreditCardReconciliationSessionStatus.COMPLETED) {
    await tx.creditCardReconciliationEvent.create({
      data: {
        sessionId: session.id,
        action: 'REOPEN',
        details: asJson({ reason: 'RESOLUTION_INVALIDATED' })
      }
    });
  }
  return true;
}

async function clearMutationToken(sessionId: number, mutationToken: string, error?: unknown) {
  await prisma.$transaction(async (tx) => {
    const cleared = await tx.creditCardReconciliationSession.updateMany({
      where: {
        id: sessionId,
        activeMutationToken: mutationToken
      },
      data: {
        activeMutationToken: null,
        activeMutationAt: null
      }
    });

    if (cleared.count > 0 && error) {
      await tx.creditCardReconciliationEvent.create({
        data: {
          sessionId,
          action: 'COMMIT_FAILED',
          details: asJson({
            message: error instanceof Error ? error.message : 'Falha inesperada no commit'
          })
        }
      });
    }
  });
}

function buildAutomaticMatchSuppression(item: any): AutomaticMatchSuppression {
  const suppressedResolution = item.resolution === CreditCardReconciliationItemResolution.LINKED_FIXED
    ? 'LINKED_FIXED'
    : 'CONFIRMED_EXISTING';
  const previousData = item.resolutionData && typeof item.resolutionData === 'object'
    ? item.resolutionData as Record<string, unknown>
    : {};
  const snapshot = item.snapshot as ReconciliationPreviewItem;
  const linkedTransactionIds = item.transactions
    .map((link: any) => link.transactionId)
    .filter((id: unknown): id is number => typeof id === 'number');
  const previousTransactionIds = Array.isArray(previousData.transactionIds)
    ? previousData.transactionIds.filter((id): id is number => typeof id === 'number')
    : [];
  const transactionIds = Array.from(new Set([...linkedTransactionIds, ...previousTransactionIds]));
  const previousTransactionId = typeof previousData.transactionId === 'number'
    ? previousData.transactionId
    : null;
  const transactionId = previousTransactionId ?? (transactionIds.length === 1 ? transactionIds[0]! : null);

  const snapshotMatch = suppressedResolution === 'CONFIRMED_EXISTING'
    ? snapshot.matchedTransactions.find((match) =>
        match.matchSource === 'TRANSACTION' &&
        match.id !== null &&
        transactionIds.includes(match.id)
      )
    : snapshot.matchedTransactions.find((match) =>
        match.matchSource === 'PROJECTED_FIXED' &&
        (
          (typeof previousData.matchKey === 'string' && match.matchKey === previousData.matchKey) ||
          (
            typeof previousData.fixedTemplateId === 'number' &&
            match.fixedTemplateId === previousData.fixedTemplateId
          )
        )
      ) || snapshot.matchedTransactions.find((match) => match.matchSource === 'PROJECTED_FIXED');

  return {
    mode: 'AUTO_MATCH_SUPPRESSED',
    suppressedResolution,
    matchKey: typeof previousData.matchKey === 'string'
      ? previousData.matchKey
      : snapshotMatch?.matchKey || null,
    transactionId,
    transactionIds,
    fixedTemplateId: typeof previousData.fixedTemplateId === 'number'
      ? previousData.fixedTemplateId
      : snapshotMatch?.fixedTemplateId || null,
    occurrenceKey: typeof previousData.occurrenceKey === 'string'
      ? previousData.occurrenceKey
      : snapshotMatch?.occurrenceKey || null
  };
}

function isPrismaUniqueError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

type SavedSession = Awaited<ReturnType<typeof loadScopedSession>>;
type WorkspaceSession = NonNullable<Awaited<ReturnType<typeof loadWorkspaceSession>>>;
type RefreshSource = { fileName: string; fileData: Buffer; openFinanceBillKey?: string | null };

function provisional(session: Pick<SavedSession, 'sourceType' | 'openFinanceBillKey'>) {
  return session.sourceType === 'OPEN_FINANCE' && !session.openFinanceBillKey;
}

// The account row is locked before checking. Two different billing periods
// must never acquire the same unbilled transaction concurrently.
async function assertAvailableMovements(
  tx: Prisma.TransactionClient, accountId: number, currentId: number | undefined, keys: string[]
) {
  if (!keys.length) return;
  const conflict = await tx.creditCardReconciliationItem.findFirst({
    where: {
      sourceItemId: { in: keys },
      session: { accountId, sourceType: 'OPEN_FINANCE', ...(currentId && { id: { not: currentId } }) }
    },
    select: { id: true }
  });
  if (conflict) {
    throw new OpenFinanceError('Uma das compras já está em outra conciliação deste cartão. Atualize a lista e revise a seleção.', 409);
  }
}

function refreshConflict() {
  return new CreditCardReconciliationSessionError(
    'A fatura ou a conciliação mudou. Confira uma nova prévia antes de atualizar.', 'REVISION_CONFLICT', 409
  );
}

function assertRefreshAllowed(session: SavedSession, input: RefreshInput) {
  assertExpectedRevision(session, input.expectedRevision);
  assertNoLiveMutation(session);
  if (session.status !== 'OPEN') {
    throw new CreditCardReconciliationSessionError('Reabra a conciliação antes de atualizar a fatura.', 'SESSION_COMPLETED', 409);
  }
  if (session.sourceType !== input.sourceType) {
    throw new CreditCardReconciliationSessionError('Use a mesma origem da fatura salva para atualizar.', 'SESSION_FILE_CONFLICT', 409);
  }
}

async function readRefreshSource(
  context: CreditCardReconciliationSessionContext, session: SavedSession, input: RefreshInput
): Promise<RefreshSource> {
  if (input.sourceType === 'OPEN_FINANCE') {
    if (!session.openFinanceAccountKey) throw refreshConflict();
    if (session.openFinanceBillKey && (input.billKey !== undefined || input.provisionalItemKeys !== undefined)) {
      throw new OpenFinanceError('Uma fatura definitiva só pode ser atualizada com a mesma fatura do banco.', 409);
    }
    if (input.billKey !== undefined && input.provisionalItemKeys !== undefined) throw refreshConflict();
    const billKey = session.openFinanceBillKey ?? input.billKey;
    const latest = billKey
      ? await fetchCardSnapshot(context, billKey)
      : await fetchProvisionalSnapshot(context, input.provisionalItemKeys ?? [],
        session.referenceYear, session.referenceMonth, session.fileData);
    if (latest.openFinanceAccountKey !== session.openFinanceAccountKey) throw refreshConflict();
    return latest;
  }
  const fileData = decodeFile(input.fileBase64);
  if (input.sourceType === 'NUBANK_OFX' &&
      parseCreditCardOfx(fileData).accountKey !== parseCreditCardOfx(Buffer.from(session.fileData)).accountKey) {
    throw new CreditCardReconciliationSessionError('O arquivo OFX pertence a outro cartão.', 'SESSION_FILE_CONFLICT', 409);
  }
  return { fileData, fileName: input.fileName };
}

async function prepareRefreshPlan(
  tx: Prisma.TransactionClient, context: CreditCardReconciliationSessionContext,
  session: WorkspaceSession, incoming: ReconciliationPreviewResult, source: RefreshSource
) {
  const original = await rebuildPersistedSessionPreview(context, session, session.items, tx);
  assertPersistedPreviewIdentity(session, session.items, original);
  const plan = planCardRefresh(incoming.statement.sourceType, session.items, incoming.items);
  if (!incoming.items.length || new Set(incoming.items.map(item => item.id)).size !== incoming.items.length) {
    throw new CreditCardReconciliationSessionError('Não foi possível identificar os itens da nova fatura.', 'SESSION_FILE_CONFLICT', 409);
  }
  // Some file formats provide an export date instead of the actual due date.
  // Never infer that two unrelated statements are the same from that date.
  if (session.sourceType !== 'OPEN_FINANCE' && session.items.length && !plan.preserved.size &&
      !plan.changes.some(change => change.before && change.after)) {
    throw new CreditCardReconciliationSessionError(
      'Nenhuma compra em comum com a fatura salva. Confira o cartão e o vencimento do arquivo.', 'SESSION_FILE_CONFLICT', 409
    );
  }

  const byOldId = new Map(session.items.map(item => [item.sourceItemId, item]));
  const byIncomingId = new Map(incoming.items.map(item => [item.id, item]));
  const mapped = Array.from(plan.preserved, ([newId, oldId]) => ({
    ...byOldId.get(oldId)!, sourceItemId: newId
  }));
  // Re-evaluate the saved choices against the locked Cash evidence, including
  // manual fixed selections whose line number may have moved in the new file.
  const updated = await rebuildPersistedSessionPreview(context, { ...session, ...source }, mapped, tx);
  const invalid = staleResolutions(context, { ...session, items: mapped }, updated);
  for (const item of invalid) {
    const previous = byOldId.get(plan.preserved.get(item.sourceItemId)!)!;
    markRefreshChanged(plan, previous, byIncomingId.get(item.sourceItemId)!);
  }
  // Save the classification rebuilt with the remapped manual choices. An
  // older projection can only be recovered from that item's saved snapshot.
  return { ...plan, preview: updated };
}

async function saveRefresh(
  tx: Prisma.TransactionClient, context: CreditCardReconciliationSessionContext, session: WorkspaceSession,
  source: RefreshSource, fileHash: string, incoming: ReconciliationPreviewResult, plan: ReturnType<typeof planCardRefresh>
) {
  const sessionId = session.id;
  const updated = await tx.creditCardReconciliationSession.updateMany({
    where: { ...revisionCasWhere(sessionId, session.revision), status: 'OPEN' },
    data: {
      fileName: source.fileName, fileData: source.fileData, fileHash,
      openFinanceBillKey: source.openFinanceBillKey,
      statementSnapshot: asJson(incoming.statement), parserVersion: PARSER_VERSION,
      revision: { increment: 1 }, updatedBy: context.userId, activeMutationToken: null, activeMutationAt: null
    }
  });
  if (updated.count !== 1) throw refreshConflict();

  const oldIds = new Map(session.items.map(item => [item.sourceItemId, item.id]));
  const retained = new Set(plan.preserved.values());
  const retired = session.items.filter(item => !retained.has(item.sourceItemId));
  if (retired.length) {
    const itemIds = retired.map(item => item.id);
    // Keep the event trail. Only retire reconciliation rows and their claims,
    // never the financial transactions, recurrence or invoice.
    await tx.creditCardReconciliationEvent.updateMany({
      where: { sessionId, itemId: { in: itemIds } }, data: { itemId: null }
    });
    await tx.creditCardReconciliationItem.deleteMany({ where: { sessionId, id: { in: itemIds } } });
  }
  const records = buildPersistedItemRecords(incoming);
  const kept = records.flatMap(record => {
    const oldSource = plan.preserved.get(record.sourceItemId);
    return oldSource ? [{ ...record, id: oldIds.get(oldSource)! }] : [];
  });
  if (kept.length) {
    // Both keys are unique per session. Move them out of the parser's
    // namespace before a permutation, preserving all item PKs and FKs.
    await tx.$executeRaw`
      UPDATE "CreditCardReconciliationItem"
      SET "sourceItemId" = 'refresh-' || id, "identityKey" = 'refresh-' || id
      WHERE "sessionId" = ${sessionId}
    `;
    const moved = await tx.$executeRaw`
      UPDATE "CreditCardReconciliationItem" AS item
      SET "sourceItemId" = r."sourceItemId", "identityKey" = r."identityKey",
          "position" = r."position", snapshot = r.snapshot, "updatedAt" = CURRENT_TIMESTAMP
      FROM jsonb_to_recordset(${JSON.stringify(kept)}::jsonb) AS r(
        id integer, "sourceItemId" text, "identityKey" text, "position" integer, snapshot jsonb
      )
      WHERE item."sessionId" = ${sessionId} AND item.id = r.id
    `;
    if (moved !== kept.length) throw refreshConflict();
  }
  const pending = records.filter(record => !plan.preserved.has(record.sourceItemId));
  if (pending.length) {
    // Even exact suggestions for new or changed rows require review.
    await tx.creditCardReconciliationItem.createMany({
      data: pending.map(record => ({ ...record, sessionId }))
    });
  }
  await tx.creditCardReconciliationEvent.create({
    data: {
      sessionId, userId: context.userId, action: 'REFRESH',
      details: asJson({
        previousFileHash: session.fileHash, fileHash, summary: plan.summary,
        ...(provisional(session) && { provisionalAccount: session.openFinanceAccountKey }),
        retired: retired.map(item => ({
          itemId: item.id, sourceItemId: item.sourceItemId, resolution: item.resolution,
          ...(provisional(session) && decisionEvidence(item)),
          transactionIds: item.transactions.map(link => link.transactionId)
        }))
      })
    }
  });
}

function refreshStatement(
  context: CreditCardReconciliationSessionContext, sessionId: number, input: RefreshInput & { previewToken: string }
): ReturnType<typeof buildWorkspace>;
function refreshStatement(
  context: CreditCardReconciliationSessionContext, sessionId: number, input: RefreshInput & { previewToken?: undefined }
): Promise<RefreshPreview>;
async function refreshStatement(
  context: CreditCardReconciliationSessionContext, sessionId: number, input: RefreshInput
): Promise<RefreshPreview | Awaited<ReturnType<typeof buildWorkspace>>> {
  const saved = await prisma.$transaction(async tx => {
    const session = await loadScopedSession(tx, context, sessionId);
    assertRefreshAllowed(session, input);
    await ensureMutationTarget(tx, context, session);
    return session;
  });

  // Read the provider again on confirmation, always outside the database
  // locks. An official bill is immutable once selected. Promotion is bound to
  // the same account, billing period, revision and evidence the user reviewed.
  const source = await readRefreshSource(context, saved, input);
  const fileHash = sha256(source.fileData);
  const unchanged = fileHash === saved.fileHash;
  const incoming = unchanged ? null : await CreditCardStatementReconciliationService.buildPreview({
    accountId: context.accountId, companyId: context.companyId,
    sourceType: input.sourceType, fileName: source.fileName,
    fileBase64: source.fileData.toString('base64'),
    targetReferenceYear: saved.referenceYear, targetReferenceMonth: saved.referenceMonth,
    // Comparing a statement must not trigger external AI calls.
    categorySuggestionsByItemId: {}
  });

  const review = await prisma.$transaction(async tx => {
    await lockMutationTarget(tx, context, saved);
    if (saved.openFinanceAccountKey) await validateCardLink(context, tx, saved.openFinanceAccountKey);
    let session = await loadWorkspaceSession(tx, context, sessionId);
    if (!session) throw refreshConflict();
    assertRefreshAllowed(session, input);
    if (incoming) {
      await lockPreviewEvidenceRows(tx, context, incoming, session.items);
      session = await loadWorkspaceSession(tx, context, sessionId);
      if (!session) throw refreshConflict();
      assertRefreshAllowed(session, input);
    }
    if (session.fileHash !== saved.fileHash || sha256(Buffer.from(session.fileData)) !== saved.fileHash) {
      throw refreshConflict();
    }
    const previousTotal = (session.statementSnapshot as { totalAmount: string }).totalAmount;
    if (input.sourceType === 'OPEN_FINANCE' && incoming) {
      if (source.openFinanceBillKey) {
        const other = await tx.creditCardReconciliationSession.findFirst({
          where: { id: { not: session.id }, openFinanceBillKey: source.openFinanceBillKey }, select: { id: true }
        });
        if (other) throw new OpenFinanceError('Esta fatura do banco já está em outra conciliação.', 409);
      } else {
        await assertAvailableMovements(tx, context.accountId, session.id, input.provisionalItemKeys ?? []);
      }
    }
    const plan = incoming
      ? await prepareRefreshPlan(tx, context, session, incoming, source)
      : {
          preview: null,
          preserved: new Map(session.items.map(item => [item.sourceItemId, item.sourceItemId])),
          summary: {
            preservedCount: session.items.filter(item => item.resolution !== 'PENDING').length,
            unchangedCount: session.items.length, addedCount: 0, changedCount: 0, removedCount: 0, ambiguousCount: 0
          },
          changes: []
        };
    const { summary, changes } = plan;
    const total = plan.preview?.statement.totalAmount ?? previousTotal;
    const previewToken = sha256(JSON.stringify([
      context.accountId, context.userId, session.id, session.revision, session.fileHash,
      input.sourceType, source.fileName, fileHash, total, summary, changes, [...plan.preserved]
    ]));
    if (input.previewToken !== undefined) {
      if (input.previewToken !== previewToken) throw refreshConflict();
      if (plan.preview) {
        await saveRefresh(tx, context, session, source, fileHash, plan.preview, plan);
      }
    }
    const unavailable = source.openFinanceBillKey === null
      ? (plan.preview?.items ?? session.items.map(item => item.snapshot as unknown as ReconciliationPreviewItem))
        .filter(item => item.openFinance?.unavailable)
        .map(item => ({ id: item.id, description: item.sourceDescription, date: item.purchaseDate, amount: item.amount }))
      : undefined;
    return { previewToken, unchanged, previousTotal, total, summary, changes, unavailable };
  }, { timeout: 120000, maxWait: 10000 });
  return input.previewToken === undefined ? review : buildWorkspace(context, sessionId);
}

export default class CreditCardReconciliationSessionService {
  static async start(
    context: CreditCardReconciliationSessionContext,
    input: StartSessionInput
  ) {
    const preflight = await prisma.$transaction(async (tx) => {
      await ensureCreditCardAccount(tx, context, true);
      await ensureTargetInvoiceIsNotPaid(
        tx,
        context.accountId,
        input.targetReferenceYear,
        input.targetReferenceMonth
      );
      return tx.creditCardReconciliationSession.findUnique({
        where: {
          unique_credit_card_reconciliation_session: {
            accountId: context.accountId,
            referenceYear: input.targetReferenceYear,
            referenceMonth: input.targetReferenceMonth
          }
        }
      });
    });

    checkSessionOwner(context, preflight);
    const { fileData, fileName, openFinanceAccountKey, openFinanceBillKey } =
      input.sourceType === 'OPEN_FINANCE'
        ? 'billKey' in input ? await fetchCardSnapshot(context, input.billKey)
          : await fetchProvisionalSnapshot(context, input.provisionalItemKeys,
            input.targetReferenceYear, input.targetReferenceMonth)
        : { fileData: decodeFile(input.fileBase64), fileName: input.fileName,
            openFinanceAccountKey: null, openFinanceBillKey: null };
    const fileHash = sha256(fileData);
    if (preflight?.fileHash === fileHash && preflight.sourceType === input.sourceType) {
      return buildWorkspace(context, preflight.id);
    }

    if (preflight && !input.replace) {
      throw new CreditCardReconciliationSessionError(
        'Já existe uma conciliação nesta fatura. Confirme a substituição para continuar.',
        'SESSION_FILE_CONFLICT',
        409,
        { currentRevision: preflight.revision, currentSessionId: preflight.id }
      );
    }

    if (
      preflight &&
      (input.expectedSessionId !== preflight.id || input.expectedRevision !== preflight.revision)
    ) {
      throw new CreditCardReconciliationSessionError(
        'A sessao mudou antes da substituicao do arquivo. Atualize a tela e tente novamente.',
        'REVISION_CONFLICT',
        409,
        { currentRevision: preflight.revision, currentSessionId: preflight.id }
      );
    }

    const preview = await CreditCardStatementReconciliationService.buildPreview({
      accountId: context.accountId,
      companyId: context.companyId,
      sourceType: input.sourceType,
      targetReferenceYear: input.targetReferenceYear,
      targetReferenceMonth: input.targetReferenceMonth,
      fileBase64: fileData.toString('base64'),
      fileName
    });
    const categorySuggestionsByItemId = Object.fromEntries(
      preview.items.map((item) => [item.id, item.categorySuggestion])
    );
    const rebuildPreviewUnderLock = (tx: Prisma.TransactionClient) =>
      CreditCardStatementReconciliationService.buildPreview({
        accountId: context.accountId,
        companyId: context.companyId,
        sourceType: input.sourceType,
        targetReferenceYear: input.targetReferenceYear,
        targetReferenceMonth: input.targetReferenceMonth,
        fileBase64: fileData.toString('base64'),
        fileName,
        categorySuggestionsByItemId,
        existingTx: tx
      });

    let sessionId: number;
    try {
      sessionId = await prisma.$transaction(async (tx) => {
        await lockMutationTarget(tx, context, {
          referenceYear: input.targetReferenceYear,
          referenceMonth: input.targetReferenceMonth
        });
        if (openFinanceAccountKey) await validateCardLink(context, tx, openFinanceAccountKey);

        const current = await tx.creditCardReconciliationSession.findUnique({
          where: {
            unique_credit_card_reconciliation_session: {
              accountId: context.accountId,
              referenceYear: input.targetReferenceYear,
              referenceMonth: input.targetReferenceMonth
            }
          }
        });

        checkSessionOwner(context, current);
        if (input.sourceType === 'OPEN_FINANCE' && !openFinanceBillKey) {
          await assertAvailableMovements(tx, context.accountId, current?.id, preview.items.map(item => item.id));
        }
        if (!current) {
          const lockedPreview = await rebuildPreviewUnderLock(tx);
          const itemRecords = buildInitialItemRecords(lockedPreview, context.userId);
          const created = await tx.creditCardReconciliationSession.create({
            data: {
              accountId: context.accountId,
              referenceYear: input.targetReferenceYear,
              referenceMonth: input.targetReferenceMonth,
              sourceType: input.sourceType as FinancialTransactionImportSourceType,
              openFinanceAccountKey,
              openFinanceBillKey,
              fileHash,
              fileName,
              fileData,
              statementSnapshot: asJson(lockedPreview.statement),
              parserVersion: PARSER_VERSION,
              createdBy: context.userId,
              updatedBy: context.userId,
              items: {
                create: itemRecords
              }
            }
          });
          await tx.creditCardReconciliationEvent.create({
            data: {
              sessionId: created.id,
              userId: context.userId,
              action: 'START',
              details: asJson({ fileHash, fileName, itemCount: itemRecords.length })
            }
          });
          await createAutomaticResolutionEvents(
            tx,
            created.id,
            context.userId,
            itemRecords
          );
          await persistAutomaticExistingMatches(
            tx,
            context,
            {
              id: created.id,
              referenceYear: input.targetReferenceYear,
              referenceMonth: input.targetReferenceMonth
            },
            lockedPreview
          );
          return created.id;
        }

        if (current.fileHash === fileHash && current.sourceType === input.sourceType) {
          return current.id;
        }

        if (!input.replace) {
          throw new CreditCardReconciliationSessionError(
            'Ja existe outro arquivo nesta conciliacao. Confirme a substituicao para continuar.',
            'SESSION_FILE_CONFLICT',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }

        if (
          input.expectedSessionId !== current.id ||
          input.expectedRevision !== current.revision
        ) {
          throw new CreditCardReconciliationSessionError(
            'A sessao mudou antes da substituicao do arquivo. Atualize a tela e tente novamente.',
            'REVISION_CONFLICT',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }

        if (current.status !== CreditCardReconciliationSessionStatus.OPEN) {
          throw new CreditCardReconciliationSessionError(
            'Reabra a conciliacao antes de substituir o arquivo',
            'SESSION_COMPLETED',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }
        assertNoLiveMutation(current);
        const lockedPreview = await rebuildPreviewUnderLock(tx);
        const itemRecords = buildInitialItemRecords(lockedPreview, context.userId);

        const replaced = await tx.creditCardReconciliationSession.updateMany({
          where: revisionCasWhere(current.id, current.revision),
          data: {
            sourceType: input.sourceType as FinancialTransactionImportSourceType,
            openFinanceAccountKey,
            openFinanceBillKey,
            ...(openFinanceAccountKey && { createdBy: context.userId }),
            fileHash,
            fileName,
            fileData,
            statementSnapshot: asJson(lockedPreview.statement),
            parserVersion: PARSER_VERSION,
            revision: { increment: 1 },
            updatedBy: context.userId,
            activeMutationToken: null,
            activeMutationAt: null
          }
        });
        if (replaced.count !== 1) {
          throw new CreditCardReconciliationSessionError(
            'A conciliacao mudou durante a substituicao do arquivo.',
            'REVISION_CONFLICT',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }

        await tx.creditCardReconciliationItem.deleteMany({ where: { sessionId: current.id } });
        await tx.creditCardReconciliationItem.createMany({
          data: itemRecords.map((item) => ({ ...item, sessionId: current.id }))
        });
        await tx.creditCardReconciliationEvent.create({
          data: {
            sessionId: current.id,
            userId: context.userId,
            action: 'REPLACE',
            details: asJson({
              previousFileHash: current.fileHash,
              fileHash,
              fileName,
              itemCount: itemRecords.length
            })
          }
        });
        await createAutomaticResolutionEvents(
          tx,
          current.id,
          context.userId,
          itemRecords
        );
        await persistAutomaticExistingMatches(
          tx,
          context,
          {
            id: current.id,
            referenceYear: input.targetReferenceYear,
            referenceMonth: input.targetReferenceMonth
          },
          lockedPreview
        );
        return current.id;
      }, {
        timeout: 120000,
        maxWait: 10000
      });
    } catch (error) {
      if (!isPrismaUniqueError(error)) {
        throw error;
      }

      const concurrent = await prisma.creditCardReconciliationSession.findUnique({
        where: {
          unique_credit_card_reconciliation_session: {
            accountId: context.accountId,
            referenceYear: input.targetReferenceYear,
            referenceMonth: input.targetReferenceMonth
          }
        }
      });
      if (
        !concurrent ||
        concurrent.fileHash !== fileHash ||
        concurrent.sourceType !== input.sourceType
      ) {
        throw new CreditCardReconciliationSessionError(
          'Outra sessao ou item foi criado durante a operacao. Atualize a tela e tente novamente.',
          'SESSION_FILE_CONFLICT',
          409,
          {
            currentRevision: concurrent?.revision,
            currentSessionId: concurrent?.id
          }
        );
      }
      sessionId = concurrent.id;
    }

    return buildWorkspace(context, sessionId);
  }

  static readonly refresh = refreshStatement;

  static async get(
    context: CreditCardReconciliationSessionContext,
    referenceYear: number,
    referenceMonth: number
  ) {
    await ensureCreditCardAccount(prisma, context, false);
    const session = await prisma.creditCardReconciliationSession.findUnique({
      where: {
        unique_credit_card_reconciliation_session: {
          accountId: context.accountId,
          referenceYear,
          referenceMonth
        }
      },
      select: { id: true }
    });

    if (!session) {
      return { session: null, preview: null, progress: null, events: [] };
    }

    return buildWorkspace(context, session.id);
  }

  static async analyzeValues(
    context: CreditCardReconciliationSessionContext,
    sessionId: number,
    expectedRevision: number
  ) {
    const workspace = await buildWorkspace(context, sessionId);
    if (!workspace.session || !workspace.preview) {
      throw new CreditCardReconciliationSessionError(
        'Sessao de conciliacao de cartao nao encontrada',
        'RECONCILIATION_SESSION_NOT_FOUND',
        404
      );
    }
    assertExpectedRevision(workspace.session, expectedRevision);

    if (workspace.session.sourceType === 'OPEN_FINANCE') {
      throw new OpenFinanceError('O parecer externo de IA não está disponível para dados do Open Finance.', 403);
    }
    const analysis = await CreditCardReconciliationValueAnalysisService.analyze({
      companyId: context.companyId,
      comparison: workspace.preview.valueComparison
    });
    const currentSession = await loadScopedSession(prisma, context, sessionId);
    assertExpectedRevision(currentSession, expectedRevision);
    assertNoLiveMutation(currentSession);

    return {
      sessionId,
      revision: expectedRevision,
      generatedAt: new Date().toISOString(),
      analysis
    };
  }

  static async commit(
    context: CreditCardReconciliationSessionContext,
    sessionId: number,
    expectedRevision: number,
    selectedItems: CommitSelection[]
  ) {
    const inputByItemId = new Map(selectedItems.map(item => [item.itemId, item]));
    const mutationToken = randomUUID();
    const claimed = await prisma.$transaction(async (tx) => {
      const session = await loadScopedSession(tx, context, sessionId);
      await lockMutationTarget(tx, context, session);
      assertExpectedRevision(session, expectedRevision);
      assertNoLiveMutation(session);
      if (session.status !== CreditCardReconciliationSessionStatus.OPEN) {
        throw new CreditCardReconciliationSessionError(
          'Reabra a conciliacao antes de processar itens',
          'SESSION_COMPLETED',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      const itemIds = Array.from(new Set(selectedItems.map((item) => item.itemId)));
      if (itemIds.length !== selectedItems.length) {
        throw new Error('Itens repetidos nao sao permitidos');
      }
      const allPersistedItems = await tx.creditCardReconciliationItem.findMany({
        where: { sessionId },
        orderBy: { position: 'asc' }
      });
      const lockedPreview = await rebuildPersistedSessionPreview(
        context,
        session,
        allPersistedItems,
        tx
      );
      assertPersistedPreviewIdentity(session, allPersistedItems, lockedPreview);
      const projectedPreview = await projectPreviewForWorkspace(
        context,
        { ...session, items: allPersistedItems },
        lockedPreview,
        tx
      );
      const persistedItems = allPersistedItems.filter((item) =>
        itemIds.includes(item.sourceItemId)
      );
      if (persistedItems.length !== itemIds.length) {
        throw new Error('Um ou mais itens nao pertencem a esta conciliacao');
      }
      if (persistedItems.some(item => !canCommitItem(item, inputByItemId.get(item.sourceItemId)))) {
        throw new CreditCardReconciliationSessionError(
          'Um ou mais itens selecionados ja foram resolvidos',
          'ITEM_STATE_CONFLICT',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }
      const overrideEligibility = buildCommitOverrideEligibility(
        selectedItems,
        persistedItems,
        lockedPreview,
        projectedPreview
      );

      const updated = await tx.creditCardReconciliationSession.updateMany({
        where: {
          ...revisionCasWhere(session.id, expectedRevision),
          status: CreditCardReconciliationSessionStatus.OPEN
        },
        data: {
          updatedBy: context.userId,
          activeMutationToken: mutationToken,
          activeMutationAt: new Date()
        }
      });
      if (updated.count !== 1) {
        throw new CreditCardReconciliationSessionError(
          'A conciliacao mudou durante a operacao. Atualize a tela e tente novamente.',
          'REVISION_CONFLICT',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      await tx.creditCardReconciliationEvent.create({
        data: {
          sessionId: session.id,
          userId: context.userId,
          action: 'COMMIT_STARTED',
          details: asJson({ itemIds })
        }
      });

      return {
        ...session,
        claimedRevision: expectedRevision,
        overrideEligibility
      };
    });

    let result: ReconciliationCommitResult;
    try {
      await verifyCardSnapshot(context, claimed, selectedItems.map(item => item.itemId));
      result = await prisma.$transaction(async (tx) => {
        const current = await loadScopedSession(tx, context, sessionId);
        await lockMutationTarget(tx, context, current);
        if (current.openFinanceAccountKey) await validateCardLink(context, tx, current.openFinanceAccountKey);
        if (
          current.activeMutationToken !== mutationToken ||
          current.revision !== claimed.claimedRevision
        ) {
          throw new CreditCardReconciliationSessionError(
            'A reserva da operacao de conciliacao nao e mais valida',
            'REVISION_CONFLICT',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }

        const itemIds = selectedItems.map((item) => item.itemId);
        const initialEvidenceSession = await loadWorkspaceSession(tx, context, sessionId);
        if (!initialEvidenceSession) {
          throw new CreditCardReconciliationSessionError(
            'Sessao de conciliacao de cartao nao encontrada',
            'RECONCILIATION_SESSION_NOT_FOUND',
            404
          );
        }
        const initialPreview = await rebuildPersistedSessionPreview(
          context,
          initialEvidenceSession,
          initialEvidenceSession.items,
          tx
        );
        await lockPreviewEvidenceRows(tx, context, initialPreview, initialEvidenceSession.items, selectedItems);

        const session = await loadWorkspaceSession(tx, context, sessionId);
        if (
          !session ||
          session.activeMutationToken !== mutationToken ||
          session.revision !== claimed.claimedRevision
        ) {
          throw new CreditCardReconciliationSessionError(
            'A reserva da operacao de conciliacao nao e mais valida',
            'REVISION_CONFLICT',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }
        const allPersistedItems = session.items;
        const persistedItems = allPersistedItems.filter((item) =>
          itemIds.includes(item.sourceItemId)
        );
        if (
          persistedItems.length !== itemIds.length ||
          persistedItems.some(item => !canCommitItem(item, inputByItemId.get(item.sourceItemId)))
        ) {
          throw new CreditCardReconciliationSessionError(
            'Um ou mais itens selecionados mudaram depois da reserva da operacao',
            'ITEM_STATE_CONFLICT',
            409,
            { currentRevision: current.revision, currentSessionId: current.id }
          );
        }

        // Rebuild after the candidate/template row locks and bind every
        // exceptional duplicate override to the exact operational state the
        // user acted on, so a concurrent evidence mutation cannot be bypassed.
        const revalidatedPreview = await rebuildPersistedSessionPreview(
          context,
          session,
          allPersistedItems,
          tx
        );
        assertPersistedPreviewIdentity(session, allPersistedItems, revalidatedPreview);
        if (session.sourceType === 'OPEN_FINANCE') {
          const previous = await previousDecisions(tx, context.companyId, session, revalidatedPreview.items);
          if (selectedItems.some(selection => {
            const view = previous.get(selection.itemId)?.view;
            const retryFixed = selection.action === 'LINK_FIXED' && view?.retryFixedTransactionId &&
              selection.fixedTransactionId === view.retryFixedTransactionId;
            return view?.blockImport && !retryFixed;
          })) {
            throw new OpenFinanceError('Compra já conferida em outra versão da fatura. Revise o vínculo anterior antes de importar.', 409);
          }
        }
        const revalidatedProjection = await projectPreviewForWorkspace(
          context,
          { ...session, items: allPersistedItems },
          revalidatedPreview,
          tx
        );
        const revalidatedEligibility = buildCommitOverrideEligibility(
          selectedItems,
          persistedItems,
          revalidatedPreview,
          revalidatedProjection
        );
        const reservedEligibilityByItemId = new Map(
          claimed.overrideEligibility.map((entry) => [entry.itemId, entry])
        );
        const remainsReservedState = (entry: CommitOverrideEligibility) => {
          const reserved = reservedEligibilityByItemId.get(entry.itemId);
          return reserved?.fingerprint === entry.fingerprint ? reserved : null;
        };
        const forceImportItemIds = revalidatedEligibility.flatMap((entry) => {
          const reserved = remainsReservedState(entry);
          return reserved?.forceImport && entry.forceImport ? [entry.itemId] : [];
        });
        const forceLinkFixedItemIds = revalidatedEligibility.flatMap((entry) => {
          const reserved = remainsReservedState(entry);
          return reserved?.forceLinkFixed && entry.forceLinkFixed ? [entry.itemId] : [];
        });
        const completeMappedFixedItemIds = new Set(
          revalidatedEligibility.flatMap((entry) => {
            const reserved = remainsReservedState(entry);
            return reserved?.completeMappedFixed && entry.completeMappedFixed
              ? [entry.itemId]
              : [];
          })
        );

        const commitResult = await CreditCardStatementReconciliationService.commit({
          accountId: context.accountId,
          companyId: context.companyId,
          userId: context.userId,
          sourceType: session.sourceType as CreditCardReconciliationSourceType,
          targetReferenceYear: session.referenceYear,
          targetReferenceMonth: session.referenceMonth,
          fileBase64: Buffer.from(session.fileData).toString('base64'),
          fileName: session.fileName,
          selectedItems,
          allowExternalSettlement: false,
          allowPaidInvoiceSettlement: false,
          existingTx: tx,
          deferPostCommitEffects: true,
          claimedFixedOccurrences: claimedFixedOccurrences(allPersistedItems, revalidatedPreview),
          forceImportItemIds,
          forceLinkFixedItemIds
        });

      const persistedBySourceId = new Map(
        persistedItems.map((item) => [item.sourceItemId, item])
      );

      for (const itemResult of commitResult.results) {
        const persistedItem = persistedBySourceId.get(itemResult.itemId);
        const selectedInput = inputByItemId.get(itemResult.itemId);
        if (!persistedItem || !selectedInput) {
          throw new Error('Resultado de item nao pertence a operacao reservada');
        }

        let resolution: CreditCardReconciliationItemResolution | null = null;
        if (itemResult.status === 'CREATED') {
          resolution = CreditCardReconciliationItemResolution.IMPORTED;
        } else if (itemResult.status === 'LINKED_FIXED') {
          resolution = CreditCardReconciliationItemResolution.LINKED_FIXED;
        } else if (
          itemResult.status === 'SKIPPED_DUPLICATE' &&
          selectedInput.action === 'LINK_FIXED' &&
          completeMappedFixedItemIds.has(itemResult.itemId)
        ) {
          // The mapped fixed evidence was identical in both transaction phases.
          // Its durable alias is already the intended outcome, so this result
          // is terminal and idempotent for the session item.
          resolution = CreditCardReconciliationItemResolution.LINKED_FIXED;
        }

        if (resolution) {
          const resolvedAt = new Date();
          const transactionIds = itemResult.linkedFixed?.transactionId
            ? [itemResult.linkedFixed.transactionId] : itemResult.createdTransactionIds;
          await tx.creditCardReconciliationItem.update({
            where: { id: persistedItem.id },
            data: {
              resolution,
              resolutionData: asJson({
                action: selectedInput.action || 'IMPORT',
                mode: itemResult.status === 'SKIPPED_DUPLICATE' ? 'ALREADY_MAPPED'
                  : itemResult.linkedFixed?.transactionId ? 'MATERIALIZED_FIXED'
                  : itemResult.linkedFixed ? 'MANUAL_PROJECTED' : null,
                ...itemResult.linkedFixed,
                description: selectedInput.description || null,
                categoryId: selectedInput.categoryId || null,
                creditKind: selectedInput.creditKind || null,
                refundOfTransactionId: selectedInput.refundOfTransactionId || null,
                transactionIds
              }),
              resolvedAt,
              resolvedBy: context.userId
            }
          });

          if (transactionIds.length > 0) {
            const transactions = await tx.financialTransaction.findMany({
              where: {
                id: { in: transactionIds },
                companyId: context.companyId,
                ...(selectedInput.action === 'IMPORT_CREDIT'
                  ? {
                      toAccountId: context.accountId,
                      type: TransactionType.INCOME,
                      creditCardCreditKind: { not: null }
                    }
                  : {
                      fromAccountId: context.accountId,
                      type: TransactionType.EXPENSE
                    })
              },
              include: {
                creditCardInvoice: {
                  select: {
                    accountId: true,
                    referenceYear: true,
                    referenceMonth: true
                  }
                }
              }
            });
            if (transactions.length !== transactionIds.length) {
              throw new Error('Lancamento criado nao pode ser vinculado ao item da conciliacao');
            }

            const itemSnapshot = persistedItem.snapshot as unknown as ReconciliationPreviewItem;
            const anchorInstallmentNumber = itemSnapshot.installmentNumber ?? 1;
            const anchorTransactions = transactions.filter((transaction) =>
              transaction.creditCardInvoice?.accountId === context.accountId &&
              transaction.creditCardInvoice?.referenceYear === session.referenceYear &&
              transaction.creditCardInvoice?.referenceMonth === session.referenceMonth &&
              (transaction.installmentNumber ?? 1) === anchorInstallmentNumber
            );
            if (anchorTransactions.length !== 1) {
              throw new Error(
                'Nao foi possivel identificar a parcela ancora criada para esta conciliacao'
              );
            }

            const anchorTransaction = anchorTransactions[0]!;
            if (session.sourceType === 'OPEN_FINANCE' && itemResult.status === 'CREATED') {
              // A session may be replaced or reset. The movement identity survives on the actual entry.
              await tx.financialTransaction.update({
                where: { id: anchorTransaction.id },
                data: { openFinanceCardMovementKey: persistedItem.sourceItemId }
              });
            }
            await tx.creditCardReconciliationItemTransaction.create({
              data: {
                itemId: persistedItem.id,
                transactionId: anchorTransaction.id,
                transactionSnapshot: asJson(anchorTransaction)
              }
            });
            await recordCreditCardDescriptionHistory(
              tx, session.sourceType, persistedItem.id, itemSnapshot, anchorTransaction, resolvedAt
            );
          }
        }

        await tx.creditCardReconciliationEvent.create({
          data: {
            sessionId,
            itemId: persistedItem.id,
            userId: context.userId,
            action: resolution || 'COMMIT_RESULT',
            details: asJson({
              resultStatus: itemResult.status,
              message: itemResult.message,
              createdTransactionIds: itemResult.createdTransactionIds,
              linkedFixed: itemResult.linkedFixed
            })
          }
        });
      }

      const finalized = await tx.creditCardReconciliationSession.updateMany({
        where: {
          id: sessionId,
          revision: claimed.claimedRevision,
          activeMutationToken: mutationToken
        },
        data: {
          revision: { increment: 1 },
          updatedBy: context.userId,
          activeMutationToken: null,
          activeMutationAt: null
        }
      });
      if (finalized.count !== 1) {
        throw new CreditCardReconciliationSessionError(
          'A reserva da operacao de conciliacao nao e mais valida',
          'REVISION_CONFLICT',
          409,
          { currentRevision: current.revision, currentSessionId: current.id }
        );
      }

      return commitResult;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 120000,
      maxWait: 10000
    });
    } catch (error) {
      await clearMutationToken(sessionId, mutationToken, claimed.sourceType === 'OPEN_FINANCE'
        ? new Error('Não foi possível confirmar a seleção do Open Finance.')
        : error);
      if (claimed.sourceType === 'OPEN_FINANCE' && isPrismaUniqueError(error)) {
        throw new OpenFinanceError('Um lançamento já foi importado. Confira a correspondência na fatura.', 409);
      }
      throw error;
    }

    await FinancialTransactionService.publishDeferredCommitEffects({
      companyId: context.companyId,
      accountIds: [context.accountId],
      transactionIds: result.results.flatMap(item =>
        item.linkedFixed?.transactionId ? [item.linkedFixed.transactionId] : item.createdTransactionIds),
      operation: 'CREDIT_CARD_RECONCILIATION'
    });

    return {
      ...(await buildWorkspace(context, sessionId)),
      commitResult: result
    };
  }

  static async decide(
    context: CreditCardReconciliationSessionContext,
    sessionId: number,
    sourceItemId: string,
    input: ItemDecisionInput
  ) {
    await prisma.$transaction(async (tx) => {
      const session = await loadScopedSession(tx, context, sessionId);
      await lockMutationTarget(tx, context, session);
      const reviewPrevious = input.decision === 'TRANSFER_PREVIOUS' || input.decision === 'REVIEW_DISTINCT';
      if (session.openFinanceAccountKey && (input.decision === 'CONFIRM_EXISTING' || reviewPrevious)) {
        await validateCardLink(context, tx, session.openFinanceAccountKey);
      }
      assertExpectedRevision(session, input.expectedRevision);
      assertNoLiveMutation(session);
      if (session.status !== CreditCardReconciliationSessionStatus.OPEN) {
        throw new CreditCardReconciliationSessionError(
          'Reabra a conciliacao antes de alterar itens',
          'SESSION_COMPLETED',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      const item = await tx.creditCardReconciliationItem.findUnique({
        where: {
          unique_credit_card_reconciliation_source_item: {
            sessionId,
            sourceItemId
          }
        },
        include: { transactions: true }
      });
      if (!item) {
        throw new CreditCardReconciliationSessionError(
          'Item da conciliacao nao encontrado',
          'RECONCILIATION_SESSION_NOT_FOUND',
          404
        );
      }

      const snapshot = item.snapshot as unknown as ReconciliationPreviewItem;
      if (snapshot.openFinance?.unavailable && (input.decision === 'CONFIRM_EXISTING' || reviewPrevious)) {
        throw new OpenFinanceError('Esta compra não está mais disponível. Atualize a fatura antes de vincular.', 409);
      }
      let transferred: { sourceItemId: string; transactionIds: number[]; resolution: string } | undefined;
      let distinctReviewKey: string | undefined;
      const previousForItem = async () => {
        const rows = await tx.creditCardReconciliationItem.findMany({
          where: { sessionId }, select: { snapshot: true }
        });
        const previous = await previousDecisions(tx, context.companyId, session,
          rows.map(row => row.snapshot as unknown as ReconciliationPreviewItem));
        return previous.get(sourceItemId);
      };
      if (reviewPrevious) {
        if (!session.openFinanceBillKey || item.resolution !== 'PENDING' || !input.previousDecisionToken) {
          throw new OpenFinanceError('A transferência exige uma decisão válida e uma fatura definitiva.', 409);
        }
        const candidate = await previousForItem();
        if (input.decision === 'REVIEW_DISTINCT' && candidate?.view.allowDistinct &&
            candidate.view.token === input.previousDecisionToken) {
          distinctReviewKey = candidate.reviewKey;
        } else if (input.decision === 'TRANSFER_PREVIOUS') {
          transferred = candidate?.decisions?.get(input.previousDecisionToken);
        }
        if (!distinctReviewKey && !transferred) {
          throw new OpenFinanceError('A decisão anterior mudou. Consulte novamente a conciliação.', 409);
        }
      } else if (session.sourceType === 'OPEN_FINANCE' && input.decision === 'CONFIRM_EXISTING') {
        await assertAvailableMovements(tx, context.accountId, session.id, [sourceItemId]);
        if (provisional(session) && (await previousForItem())?.view.blockConfirmation) {
          throw new OpenFinanceError('Confira a compra na fatura definitiva antes de vincular.', 409);
        }
      }
      if (input.decision === 'RESTORE') {
        if (item.resolution !== CreditCardReconciliationItemResolution.IGNORED) {
          throw new CreditCardReconciliationSessionError(
            'Somente itens ignorados podem voltar para conferencia',
            'ITEM_STATE_CONFLICT',
            409,
            { currentRevision: session.revision, currentSessionId: session.id }
          );
        }
      } else if (input.decision === 'UNCONFIRM_EXISTING') {
        if (item.resolution !== CreditCardReconciliationItemResolution.CONFIRMED_EXISTING) {
          throw new CreditCardReconciliationSessionError(
            'Somente itens confirmados como existentes podem ter o vinculo removido',
            'ITEM_STATE_CONFLICT',
            409,
            { currentRevision: session.revision, currentSessionId: session.id }
          );
        }
      } else if (input.decision === 'UNLINK_FIXED') {
        if (item.resolution !== CreditCardReconciliationItemResolution.LINKED_FIXED) {
          throw new CreditCardReconciliationSessionError(
            'Somente itens vinculados a uma fixa podem ter o vinculo removido',
            'ITEM_STATE_CONFLICT',
            409,
            { currentRevision: session.revision, currentSessionId: session.id }
          );
        }
      } else if (item.resolution !== CreditCardReconciliationItemResolution.PENDING) {
        throw new CreditCardReconciliationSessionError(
          'Este item ja foi resolvido',
          'ITEM_STATE_CONFLICT',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }
      const automaticMatchSuppression =
        input.decision === 'UNCONFIRM_EXISTING' || input.decision === 'UNLINK_FIXED'
          ? buildAutomaticMatchSuppression(item)
          : null;

      let transactions: any[] = [];
      const confirmExisting = input.decision === 'CONFIRM_EXISTING' ||
        (transferred && transferred.resolution !== 'IGNORED');
      if (confirmExisting) {
        const transactionIds = Array.from(new Set(transferred?.transactionIds ?? input.transactionIds ?? []));
        if (!transactionIds.length) throw new OpenFinanceError('O vínculo anterior não está mais disponível.', 409);
        if (session.sourceType === 'OPEN_FINANCE' && !snapshot.canImport && !snapshot.canImportAsCredit) {
          throw new OpenFinanceError('Este lançamento é apenas informativo.', 409);
        }
        const accountAndTypeWhere = snapshot.direction === 'CREDIT'
          ? {
              toAccountId: context.accountId,
              type: TransactionType.INCOME,
              creditCardCreditKind: { not: null }
            }
          : {
              fromAccountId: context.accountId,
              type: TransactionType.EXPENSE
            };
        transactions = await tx.financialTransaction.findMany({
          where: {
            id: { in: transactionIds },
            companyId: context.companyId,
            ...accountAndTypeWhere,
            ...(session.sourceType === 'OPEN_FINANCE' && {
              OR: [{ openFinanceCardMovementKey: null },
                { openFinanceCardMovementKey: { in: [item.sourceItemId, ...(transferred ? [transferred.sourceItemId] : [])] } }]
            }),
            status: { not: TransactionStatus.CANCELED },
            archivedAt: null,
            isExternalCreditCardSettlement: false,
            creditCardInvoice: {
              accountId: context.accountId,
              referenceYear: session.referenceYear,
              referenceMonth: session.referenceMonth
            }
          }
        });
        if (transactions.length !== transactionIds.length) {
          throw new Error(
            'Selecione apenas lancamentos reais, ativos e pertencentes a fatura desta conciliacao'
          );
        }

        const claimedElsewhere = await tx.creditCardReconciliationItemTransaction.findFirst({
          where: {
            transactionId: { in: transactionIds },
            itemId: { not: item.id }
          }
        });
        if (claimedElsewhere) {
          throw new CreditCardReconciliationSessionError(
            'Um dos lancamentos ja foi confirmado em outro item de conciliacao',
            'TRANSACTION_ALREADY_CLAIMED',
            409,
            { currentRevision: session.revision, currentSessionId: session.id }
          );
        }
        // Only an explicit transfer may replace the imported movement's
        // deduplication key. It must survive even if the session is reset.
        if (transferred && transferred.sourceItemId !== item.sourceItemId) {
          await tx.financialTransaction.updateMany({
            where: { companyId: context.companyId, id: { in: transactionIds },
              openFinanceCardMovementKey: transferred.sourceItemId },
            data: { openFinanceCardMovementKey: item.sourceItemId }
          });
        }
      }

      const updated = await tx.creditCardReconciliationSession.updateMany({
        where: revisionCasWhere(session.id, input.expectedRevision),
        data: {
          revision: { increment: 1 },
          updatedBy: context.userId,
          activeMutationToken: null,
          activeMutationAt: null
        }
      });
      if (updated.count !== 1) {
        throw new CreditCardReconciliationSessionError(
          'A conciliacao mudou durante a operacao. Atualize a tela e tente novamente.',
          'REVISION_CONFLICT',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      if (distinctReviewKey) {
        // Acknowledging a distinct purchase never imports or resolves it.
        await tx.creditCardReconciliationEvent.create({
          data: { sessionId, itemId: item.id, userId: context.userId, action: 'REVIEW_DISTINCT',
            details: { reviewKey: distinctReviewKey } }
        });
        return;
      }
      if (input.decision === 'RESTORE') {
        await tx.creditCardReconciliationItemTransaction.deleteMany({ where: { itemId: item.id } });
        await tx.creditCardReconciliationItem.update({
          where: { id: item.id },
          data: {
            resolution: CreditCardReconciliationItemResolution.PENDING,
            resolutionData: Prisma.DbNull,
            resolvedAt: null,
            resolvedBy: null
          }
        });
      } else if (automaticMatchSuppression) {
        // The join is reconciliation evidence only. Removing it must not mutate
        // the financial transaction or the global recurring-description alias.
        await tx.creditCardReconciliationItemTransaction.deleteMany({ where: { itemId: item.id } });
        await tx.creditCardDescriptionHistory.deleteMany({ where: { itemId: item.id } });
        await tx.creditCardReconciliationItem.update({
          where: { id: item.id },
          data: {
            resolution: CreditCardReconciliationItemResolution.PENDING,
            resolutionData: asJson(automaticMatchSuppression),
            resolvedAt: null,
            resolvedBy: null
          }
        });
      } else {
        const resolution = input.decision === 'IGNORE' || transferred?.resolution === 'IGNORED'
          ? CreditCardReconciliationItemResolution.IGNORED
          : CreditCardReconciliationItemResolution.CONFIRMED_EXISTING;
        const resolvedAt = new Date();
        await tx.creditCardReconciliationItem.update({
          where: { id: item.id },
          data: {
            resolution,
            resolutionData: asJson({ transactionIds: transactions.map((transaction) => transaction.id) }),
            resolvedAt,
            resolvedBy: context.userId
          }
        });

        for (const transaction of transactions) {
          await tx.creditCardReconciliationItemTransaction.create({
            data: {
              itemId: item.id,
              transactionId: transaction.id,
              transactionSnapshot: asJson(transaction)
            }
          });
        }
        if (confirmExisting && transactions.length === 1) {
          await recordCreditCardDescriptionHistory(
            tx, session.sourceType, item.id, item.snapshot as unknown as ReconciliationPreviewItem,
            transactions[0], resolvedAt
          );
        }
      }

      await tx.creditCardReconciliationEvent.create({
        data: {
          sessionId,
          itemId: item.id,
          userId: context.userId,
          action: input.decision,
          details: automaticMatchSuppression
            ? asJson(automaticMatchSuppression)
            : asJson({ transactionIds: transactions.map((transaction) => transaction.id),
              ...(transferred && { previousSourceItemId: transferred.sourceItemId, previousResolution: transferred.resolution }) })
        }
      });
    }).catch((error) => {
      if (isPrismaUniqueError(error)) {
        throw new CreditCardReconciliationSessionError(
          'Um dos lancamentos ja foi confirmado em outro item de conciliacao',
          'TRANSACTION_ALREADY_CLAIMED',
          409
        );
      }
      throw error;
    });

    return buildWorkspace(context, sessionId);
  }

  static async updateStatus(
    context: CreditCardReconciliationSessionContext,
    sessionId: number,
    expectedRevision: number,
    status: 'OPEN' | 'COMPLETED'
  ) {
    await prisma.$transaction(async (tx) => {
      const session = await loadScopedSession(tx, context, sessionId);
      await lockMutationTarget(tx, context, session);
      assertExpectedRevision(session, expectedRevision);
      assertNoLiveMutation(session);

      const nextStatus = status as CreditCardReconciliationSessionStatus;
      if (session.status === nextStatus) {
        return;
      }

      if (nextStatus === CreditCardReconciliationSessionStatus.COMPLETED) {
        if (provisional(session)) {
          throw new OpenFinanceError('Atualize a conciliação provisória com a fatura definitiva antes de concluir.', 409);
        }
        const items = await tx.creditCardReconciliationItem.findMany({
          where: { sessionId },
          select: { resolution: true, snapshot: true }
        });
        const unresolvedImportable = items.filter((item) => {
          const snapshot = item.snapshot as { canImport?: boolean; canImportAsCredit?: boolean } | null;
          return (snapshot?.canImport !== false || snapshot.canImportAsCredit) &&
            item.resolution === CreditCardReconciliationItemResolution.PENDING;
        });
        if (unresolvedImportable.length > 0) {
          throw new Error(
            `Resolva ou ignore os ${unresolvedImportable.length} item(ns) importavel(is) pendente(s) antes de concluir`
          );
        }
      }

      const updated = await tx.creditCardReconciliationSession.updateMany({
        where: revisionCasWhere(session.id, expectedRevision),
        data: {
          status: nextStatus,
          revision: { increment: 1 },
          updatedBy: context.userId,
          completedAt: nextStatus === CreditCardReconciliationSessionStatus.COMPLETED
            ? new Date()
            : null,
          completedBy: nextStatus === CreditCardReconciliationSessionStatus.COMPLETED
            ? context.userId
            : null,
          activeMutationToken: null,
          activeMutationAt: null
        }
      });
      if (updated.count !== 1) {
        throw new CreditCardReconciliationSessionError(
          'A conciliacao mudou durante a operacao. Atualize a tela e tente novamente.',
          'REVISION_CONFLICT',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      await tx.creditCardReconciliationEvent.create({
        data: {
          sessionId,
          userId: context.userId,
          action: nextStatus === CreditCardReconciliationSessionStatus.COMPLETED
            ? 'COMPLETE'
            : 'REOPEN'
        }
      });
    });

    return buildWorkspace(context, sessionId);
  }

  static async reset(
    context: CreditCardReconciliationSessionContext,
    sessionId: number,
    expectedRevision: number
  ) {
    const result = await prisma.$transaction(async (tx) => {
      const session = await loadScopedSession(tx, context, sessionId);
      await lockSessionEvidence(tx, context, session);
      assertExpectedRevision(session, expectedRevision);
      assertNoLiveMutation(session);
      if (session.status !== CreditCardReconciliationSessionStatus.OPEN) {
        throw new CreditCardReconciliationSessionError(
          'Nao e possivel reiniciar uma conciliacao concluida',
          'SESSION_COMPLETED',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      const deleted = await tx.creditCardReconciliationSession.deleteMany({
        where: revisionCasWhere(session.id, expectedRevision)
      });
      if (deleted.count !== 1) {
        throw new CreditCardReconciliationSessionError(
          'A conciliacao mudou durante a operacao. Atualize a tela e tente novamente.',
          'REVISION_CONFLICT',
          409,
          { currentRevision: session.revision, currentSessionId: session.id }
        );
      }

      return {
        reset: true as const,
        referenceYear: session.referenceYear,
        referenceMonth: session.referenceMonth
      };
    });

    return result;
  }
}

export const __private__ = {
  buildPersistedItemRecords,
  decodeFile,
  itemIdentitySeed: stableItemIdentitySeed,
  legacyItemIdentitySeed,
  progressDto,
  sha256
};
