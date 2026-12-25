import { getHabitualExpensePreference, saveHabitualExpensePreference } from '../controllers/habitual-expense-preference.controller';
import { saveHabitualExpensePreferenceSchema } from '../validators/habitual-expense-preference.validator';
import { Router } from 'express';
import openFinanceRoutes from './open-finance.routes';
import {
  requireAccountAccess,
  requireExistingTransactionAccountAccess,
  requireTransactionAccountAccess
} from '../middlewares/financial-access.middleware';
import {
  requireCompanyOwner,
  requireCompanyOwnerOrAdmin
} from '../middlewares/company-ownership.middleware';
import { requireFeaturePermission } from '../middlewares/feature-permission.middleware';
import { requireWorkspacePlanningAccess } from '../middlewares/workspace-planning-access.middleware';
import { validate } from '../middlewares/validate.middleware';
import {
  createAccountSchema,
  updateAccountSchema,
  listAccountsSchema,
  adjustBalanceSchema
} from '../validators/financial-account.validator';
import {
  createCategorySchema,
  updateCategorySchema,
  listCategoriesSchema
} from '../validators/financial-category.validator';
import { listFinancialTagsSchema } from '../validators/financial-tag.validator';
import {
  createTransactionSchema,
  updateTransactionSchema,
  listTransactionsSchema,
  listCreditCardPurchasesSchema,
  updateTransactionStatusSchema,
  autocompleteQuerySchema
} from '../validators/financial-transaction.validator';
import { executeFinancialResetSchema } from '../validators/financial-reset.validator';
import {
  anticipateCreditCardInstallmentsSchema,
  creditCardFixedMaterializationSchema,
  createCreditCardInvoiceCreditSchema,
  getCreditCardInvoiceSchema,
  getProjectedCreditCardInvoiceSchema,
  listCreditCardInvoicesSchema,
  listRefundableCreditCardPurchasesSchema,
  payCreditCardInvoiceSchema,
  reopenCreditCardInvoiceSchema
} from '../validators/credit-card-invoice.validator';
import {
  analyzeCreditCardReconciliationValuesSchema,
  commitCreditCardReconciliationSessionSchema,
  commitCreditCardReconciliationSchema,
  decideCreditCardReconciliationItemSchema,
  getCreditCardReconciliationSessionSchema,
  previewCreditCardReconciliationSchema,
  refreshCreditCardReconciliationSessionSchema,
  resetCreditCardReconciliationSessionSchema,
  startCreditCardReconciliationSessionSchema,
  updateCreditCardReconciliationSessionStatusSchema
} from '../validators/credit-card-reconciliation.validator';
import {
  createFixedTransactionSchema,
  listFixedTransactionsSchema,
  materializeFixedTransactionSchema,
  updateFixedTransactionSchema
} from '../validators/fixed-transaction.validator';
import {
  financialForecastSchema,
  getFinancialDashboardHistorySchema,
  getFinancialDashboardMonthlySchema
} from '../validators/financial-dashboard.validator';
import { updateVariableProjectionPreferenceSchema } from '../validators/variable-projection-preference.validator';
import { savePersonalFinancialProfileSchema } from '../validators/personal-financial-profile.validator';
import {
  createMonthlyCategoryBudgetSchema,
  endRecurringMonthlyCategoryBudgetSchema,
  getMonthlyCategoryBudgetSchema,
  replaceMonthlyCategoryBudgetSchema
} from '../validators/monthly-category-budget.validator';
import {
  createFinancialProvisionEntrySchema,
  createFinancialProvisionSchema,
  updateFinancialProvisionSchema,
  useFinancialProvisionSchema
} from '../validators/financial-provision.validator';
import {
  confirmFinancialPlanningAnalysisSchema,
  getFinancialPlanningSnapshotSchema,
  listFinancialPlanningGuidanceSchema,
  listFinancialPlanningSnapshotsSchema,
  previewFinancialPlanningAnalysisSchema
} from '../validators/financial-planning-analysis.validator';
import {
  createAccount,
  getAccounts,
  getAccountById,
  updateAccount,
  deleteAccount,
  adjustBalance
} from '../controllers/financial-account.controller';
import { listFinancialBanks } from '../controllers/bank.controller';
import {
  createCategory,
  getCategories,
  getCategoryById,
  updateCategory,
  deleteCategory
} from '../controllers/financial-category.controller';
import { listFinancialTags } from '../controllers/financial-tag.controller';
import {
  setDefaultAccount,
  unsetDefaultAccount,
  setDefaultCategory,
  unsetDefaultCategory,
  getCompanyDefaults
} from '../controllers/default.controller';
import {
  createTransaction,
  archiveTransaction,
  getCreditCardPurchases,
  getInstallmentPurchases,
  getTransactions,
  getTransactionById,
  updateTransaction,
  updateTransactionStatus,
  unarchiveTransaction,
  deleteTransaction,
  getFinancialSummary,
  getTransactionAutocomplete
} from '../controllers/financial-transaction.controller';
import {
  executeCreditCardReset,
  previewCreditCardReset
} from '../controllers/credit-card-reset.controller';
import {
  executeFinancialReset,
  previewFinancialReset
} from '../controllers/financial-reset.controller';
import {
  archiveFixedTransactionOccurrence,
  cancelFixedTransaction,
  createFixedTransaction,
  deleteFixedTransaction,
  listFixedTransactions,
  materializeFixedTransactionOccurrence,
  updateFixedTransaction
} from '../controllers/fixed-transaction.controller';
import {
  anticipateCreditCardInstallments,
  createCreditCardInvoiceCredit,
  getCreditCardFixedMaterialization,
  getCreditCardInvoice,
  getProjectedCreditCardInvoice,
  listCreditCardInvoices,
  listCreditCardInstallmentAnticipationCandidates,
  listCreditCards,
  listRefundableCreditCardPurchases,
  materializeCreditCardFixedTransactions,
  payCreditCardInvoice,
  reopenCreditCardInvoice
} from '../controllers/credit-card-invoice.controller';
import {
  getFinancialForecast,
  getFinancialDashboardStructural,
  getFinancialDashboardHistory,
  getFinancialDashboardMonthly
} from '../controllers/financial-dashboard.controller';
import {
  getVariableProjectionPreference,
  updateVariableProjectionPreference
} from '../controllers/user-variable-projection-preference.controller';
import {
  getPersonalFinancialProfile,
  savePersonalFinancialProfile
} from '../controllers/personal-financial-profile.controller';
import {
  createMonthlyCategoryBudget,
  endRecurringMonthlyCategoryBudget,
  getMonthlyCategoryBudget,
  replaceMonthlyCategoryBudget
} from '../controllers/monthly-category-budget.controller';
import {
  addFinancialProvisionEntry,
  cancelFinancialProvision,
  createFinancialProvision,
  listFinancialProvisions,
  updateFinancialProvision,
  useFinancialProvision
} from '../controllers/financial-provision.controller';
import {
  confirmFinancialPlanningAnalysis,
  generateFinancialPlanningGuidance,
  getFinancialPlanningSnapshot,
  getFinancialPlanningSnapshotScenarios,
  listFinancialPlanningSnapshots,
  listFinancialPlanningGuidance,
  previewFinancialPlanningAnalysis
} from '../controllers/financial-planning-analysis.controller';
import {
  analyzeCreditCardReconciliationValues,
  commitCreditCardReconciliationSession,
  commitCreditCardReconciliation,
  decideCreditCardReconciliationItem,
  getCreditCardReconciliationSession,
  previewCreditCardReconciliation,
  refreshCreditCardReconciliationSession,
  resetCreditCardReconciliationSession,
  startCreditCardReconciliationSession,
  updateCreditCardReconciliationSessionStatus
} from '../controllers/credit-card-reconciliation.controller';
import financialAccountMovementRoutes from './financial-account-movement-report.routes';
import {
  loadBankReconciliation, previewBankStatement, importBankStatement, suggestBankCandidates, suggestBankCandidatesBatch,
  confirmBankMatch, confirmBankBatch, rejectBankMatch, createBankTransaction, undoBankMatch, updateBankMonthStatus,
  getBankAudit, getBankTransactions, resetBankReconciliation, scanMissingBankItems, updateBankStatementIgnore, suggestBankCreateDescription,
  getGuidedBankDiagnostics, getGuidedBankTransactions, suggestGuidedBankCandidates, suggestGuidedBankCandidatesBatch, scanGuidedBankItems, confirmGuidedBankBatch
} from '../controllers/bank-reconciliation.controller';
import rateLimit from 'express-rate-limit';

const router = Router();
router.use('/open-finance', openFinanceRoutes);
const creditCardValueAnalysisLimit = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `credit-card-values:${req.user.companyId}:${req.user.userId}`,
  message: { error: 'Aguarde um minuto antes de solicitar novos pareceres da IA.' }
});

const financialPlanningGuidanceLimit = rateLimit({
  windowMs: 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `financial-planning-guidance:${req.user.companyId}:${req.user.userId}`,
  message: { error: 'Aguarde um minuto antes de solicitar um novo parecer da IA.' }
});

const bankRouter = Router({ mergeParams: true });
bankRouter.use(requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess());
bankRouter.get('/', loadBankReconciliation);
bankRouter.post('/preview', previewBankStatement);
bankRouter.post('/imports', importBankStatement);
bankRouter.post('/reset', resetBankReconciliation);
bankRouter.post('/items/:itemId/ignored', updateBankStatementIgnore);
bankRouter.get('/items/:itemId/description-suggestion', suggestBankCreateDescription);
const bankSuggestionLimit = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => `bank:${req.user.companyId}:${req.user.userId}`,
  message: { error: 'Aguarde um minuto antes de solicitar novas sugestões.' } });
bankRouter.post('/suggestions', bankSuggestionLimit, suggestBankCandidates);
const bankRuleSuggestionLimit = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => `bank-rules:${req.user.companyId}:${req.user.userId}`,
  message: { error: 'Aguarde um minuto antes de solicitar novas buscas automáticas.' } });
bankRouter.post('/suggestions/batch', (req, res, next) => (req.body?.useAi === false ? bankRuleSuggestionLimit : bankSuggestionLimit)(req, res, next), suggestBankCandidatesBatch);
bankRouter.get('/missing', bankRuleSuggestionLimit, scanMissingBankItems);
bankRouter.get('/scan', bankRuleSuggestionLimit, scanMissingBankItems);
bankRouter.post('/confirm', confirmBankMatch);
bankRouter.post('/confirm/batch', confirmBankBatch);
bankRouter.post('/reject', rejectBankMatch);
bankRouter.post('/transactions', createBankTransaction);
bankRouter.get('/transactions', getBankTransactions);
bankRouter.post('/undo', undoBankMatch);
bankRouter.post('/status', updateBankMonthStatus);
bankRouter.get('/audit', getBankAudit);
router.use('/accounts/:id/reconciliation/:month', bankRouter);

// Both experiences use the same account/month, import, links and financial commands.
const guidedBankRouter = Router({ mergeParams: true });
guidedBankRouter.use(requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess());
guidedBankRouter.get('/diagnostics', getGuidedBankDiagnostics);
guidedBankRouter.get('/transactions', getGuidedBankTransactions);
guidedBankRouter.post('/suggestions', bankSuggestionLimit, suggestGuidedBankCandidates);
guidedBankRouter.post('/suggestions/batch', (req, res, next) => (req.body?.useAi === false ? bankRuleSuggestionLimit : bankSuggestionLimit)(req, res, next), suggestGuidedBankCandidatesBatch);
guidedBankRouter.get('/missing', bankRuleSuggestionLimit, scanGuidedBankItems);
guidedBankRouter.get('/scan', bankRuleSuggestionLimit, scanGuidedBankItems);
guidedBankRouter.post('/confirm/batch', confirmGuidedBankBatch);
guidedBankRouter.use(bankRouter);
router.use('/accounts/:id/reconciliation-v2/:month', guidedBankRouter);

router.get('/defaults', getCompanyDefaults);
router.get('/banks', requireFeaturePermission('FINANCIAL_ACCOUNTS'), listFinancialBanks);
router.get('/reset/preview', requireCompanyOwnerOrAdmin, previewFinancialReset);
router.post('/reset', requireCompanyOwnerOrAdmin, validate(executeFinancialResetSchema), executeFinancialReset);

router.post('/accounts', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(createAccountSchema), createAccount);
router.get('/accounts', validate(listAccountsSchema), getAccounts);
router.get('/accounts/:id', requireAccountAccess(), getAccountById);
router.put('/accounts/:id', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess(), validate(updateAccountSchema), updateAccount);
router.delete('/accounts/:id', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess(), deleteAccount);
router.post('/accounts/:id/adjust-balance', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess(), validate(adjustBalanceSchema), adjustBalance);

router.post('/accounts/:id/set-default', requireAccountAccess(), setDefaultAccount);
router.delete('/accounts/:id/set-default', requireAccountAccess(), unsetDefaultAccount);

router.get('/credit-cards', requireFeaturePermission('FINANCIAL_ACCOUNTS'), listCreditCards);
router.get('/credit-cards/:accountId/reset/preview', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireCompanyOwner, previewCreditCardReset);
router.post('/credit-cards/:accountId/reset', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireCompanyOwner, validate(executeFinancialResetSchema), executeCreditCardReset);
router.get('/credit-card-purchases', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(listCreditCardPurchasesSchema), getCreditCardPurchases);
router.get('/installment-purchases', requireFeaturePermission('FINANCIAL_ACCOUNTS'), getInstallmentPurchases);
router.get('/credit-cards/:accountId/invoices', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(listCreditCardInvoicesSchema), listCreditCardInvoices);
router.get('/credit-cards/:accountId/refundable-purchases', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(listRefundableCreditCardPurchasesSchema), listRefundableCreditCardPurchases);
router.get(
  '/credit-cards/:accountId/invoices/:referenceYear/:referenceMonth/fixed-materialization',
  requireFeaturePermission('FINANCIAL_ACCOUNTS'),
  requireAccountAccess('accountId'),
  validate(creditCardFixedMaterializationSchema, { source: 'params' }),
  getCreditCardFixedMaterialization
);
router.post(
  '/credit-cards/:accountId/invoices/:referenceYear/:referenceMonth/fixed-materialization',
  requireFeaturePermission('FINANCIAL_ACCOUNTS'),
  requireAccountAccess('accountId'),
  validate(creditCardFixedMaterializationSchema, { source: 'params' }),
  materializeCreditCardFixedTransactions
);
router.get('/credit-cards/:accountId/invoices/projected/:projectionKey', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(getProjectedCreditCardInvoiceSchema), getProjectedCreditCardInvoice);
router.post('/credit-cards/:accountId/reconciliation/preview', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(previewCreditCardReconciliationSchema, { source: ['body', 'params'] }), previewCreditCardReconciliation);
router.post('/credit-cards/:accountId/reconciliation/commit', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(commitCreditCardReconciliationSchema, { source: ['body', 'params'] }), commitCreditCardReconciliation);
router.post('/credit-cards/:accountId/reconciliation/sessions', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(startCreditCardReconciliationSessionSchema, { source: ['body', 'params'] }), startCreditCardReconciliationSession);
router.get('/credit-cards/:accountId/reconciliation/sessions/:referenceYear/:referenceMonth', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(getCreditCardReconciliationSessionSchema, { source: 'params' }), getCreditCardReconciliationSession);
router.post('/credit-cards/:accountId/reconciliation/sessions/:sessionId/refresh', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(refreshCreditCardReconciliationSessionSchema, { source: ['body', 'params'] }), refreshCreditCardReconciliationSession);
router.post('/credit-cards/:accountId/reconciliation/sessions/:sessionId/value-analysis', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), creditCardValueAnalysisLimit, validate(analyzeCreditCardReconciliationValuesSchema, { source: ['body', 'params'] }), analyzeCreditCardReconciliationValues);
router.post('/credit-cards/:accountId/reconciliation/sessions/:sessionId/commit', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(commitCreditCardReconciliationSessionSchema, { source: ['body', 'params'] }), commitCreditCardReconciliationSession);
router.post('/credit-cards/:accountId/reconciliation/sessions/:sessionId/items/:itemId/decision', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(decideCreditCardReconciliationItemSchema, { source: ['body', 'params'] }), decideCreditCardReconciliationItem);
router.post('/credit-cards/:accountId/reconciliation/sessions/:sessionId/status', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(updateCreditCardReconciliationSessionStatusSchema, { source: ['body', 'params'] }), updateCreditCardReconciliationSessionStatus);
router.post('/credit-cards/:accountId/reconciliation/sessions/:sessionId/reset', requireFeaturePermission('FINANCIAL_ACCOUNTS'), requireAccountAccess('accountId'), validate(resetCreditCardReconciliationSessionSchema, { source: ['body', 'params'] }), resetCreditCardReconciliationSession);
router.get('/credit-card-invoices/:id', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(getCreditCardInvoiceSchema), getCreditCardInvoice);
router.post('/credit-card-invoices/:id/credits', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(createCreditCardInvoiceCreditSchema), createCreditCardInvoiceCredit);
router.get('/credit-card-invoices/:id/anticipation-candidates', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(getCreditCardInvoiceSchema), listCreditCardInstallmentAnticipationCandidates);
router.post('/credit-card-invoices/:id/anticipations', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(anticipateCreditCardInstallmentsSchema), anticipateCreditCardInstallments);
router.post('/credit-card-invoices/:id/pay', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(payCreditCardInvoiceSchema), payCreditCardInvoice);
router.post('/credit-card-invoices/:id/reopen', requireFeaturePermission('FINANCIAL_ACCOUNTS'), validate(reopenCreditCardInvoiceSchema), reopenCreditCardInvoice);

router.post('/categories', requireFeaturePermission('FINANCIAL_CATEGORIES'), validate(createCategorySchema), createCategory);
router.get('/categories', validate(listCategoriesSchema), getCategories);
router.get('/categories/:id', getCategoryById);
router.put('/categories/:id', requireFeaturePermission('FINANCIAL_CATEGORIES'), validate(updateCategorySchema), updateCategory);
router.delete('/categories/:id', requireFeaturePermission('FINANCIAL_CATEGORIES'), deleteCategory);

router.post('/categories/:id/set-default', requireFeaturePermission('FINANCIAL_CATEGORIES'), setDefaultCategory);
router.delete('/categories/:id/set-default', requireFeaturePermission('FINANCIAL_CATEGORIES'), unsetDefaultCategory);

router.get('/tags', validate(listFinancialTagsSchema), listFinancialTags);

router.get('/preferences/habitual-expenses', requireWorkspacePlanningAccess('READ'), getHabitualExpensePreference);
router.put('/preferences/habitual-expenses', requireWorkspacePlanningAccess('MANAGE'),
  validate(saveHabitualExpensePreferenceSchema, { source: 'body' }), saveHabitualExpensePreference);

router.get('/preferences/variable-projection', getVariableProjectionPreference);
router.put(
  '/preferences/variable-projection',
  validate(updateVariableProjectionPreferenceSchema),
  updateVariableProjectionPreference
);

router.get(
  '/planning-profile',
  requireWorkspacePlanningAccess('READ'),
  getPersonalFinancialProfile
);
router.put(
  '/planning-profile',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(savePersonalFinancialProfileSchema, { source: 'body' }),
  savePersonalFinancialProfile
);

router.get(
  '/budgets/monthly',
  requireWorkspacePlanningAccess('READ'),
  validate(getMonthlyCategoryBudgetSchema, { source: 'query' }),
  getMonthlyCategoryBudget
);
router.put(
  '/budgets/monthly',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(replaceMonthlyCategoryBudgetSchema, { source: 'body' }),
  replaceMonthlyCategoryBudget
);
router.post(
  '/budgets/monthly/items',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(createMonthlyCategoryBudgetSchema, { source: 'body' }),
  createMonthlyCategoryBudget
);
router.post(
  '/budgets/monthly/recurring/:id/end',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(endRecurringMonthlyCategoryBudgetSchema, { source: 'body' }),
  endRecurringMonthlyCategoryBudget
);

router.get(
  '/budgets/provisions',
  requireWorkspacePlanningAccess('READ'),
  listFinancialProvisions
);
router.post(
  '/budgets/provisions',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(createFinancialProvisionSchema, { source: 'body' }),
  createFinancialProvision
);
router.put(
  '/budgets/provisions/:id',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(updateFinancialProvisionSchema, { source: 'body' }),
  updateFinancialProvision
);
router.post(
  '/budgets/provisions/:id/entries',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(createFinancialProvisionEntrySchema, { source: 'body' }),
  addFinancialProvisionEntry
);
router.post(
  '/budgets/provisions/:id/use',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(useFinancialProvisionSchema, { source: 'body' }),
  useFinancialProvision
);
router.post(
  '/budgets/provisions/:id/cancel',
  requireWorkspacePlanningAccess('MANAGE'),
  cancelFinancialProvision
);

router.get(
  '/budgets/planning-analysis/preview',
  requireWorkspacePlanningAccess('READ'),
  validate(previewFinancialPlanningAnalysisSchema, { source: 'query' }),
  previewFinancialPlanningAnalysis
);
router.get(
  '/budgets/planning-analysis/snapshots',
  requireWorkspacePlanningAccess('READ'),
  validate(listFinancialPlanningSnapshotsSchema, { source: 'query' }),
  listFinancialPlanningSnapshots
);
router.get(
  '/budgets/planning-analysis/snapshots/:id/scenarios',
  requireWorkspacePlanningAccess('READ'),
  validate(getFinancialPlanningSnapshotSchema, { source: 'params' }),
  getFinancialPlanningSnapshotScenarios
);
router.post(
  '/budgets/planning-analysis/snapshots/:id/guidance',
  requireWorkspacePlanningAccess('MANAGE'),
  financialPlanningGuidanceLimit,
  validate(getFinancialPlanningSnapshotSchema, { source: 'params' }),
  generateFinancialPlanningGuidance
);
router.get(
  '/budgets/planning-analysis/snapshots/:id/guidance',
  requireWorkspacePlanningAccess('READ'),
  validate(getFinancialPlanningSnapshotSchema, { source: 'params' }),
  validate(listFinancialPlanningGuidanceSchema, { source: 'query' }),
  listFinancialPlanningGuidance
);
router.get(
  '/budgets/planning-analysis/snapshots/:id',
  requireWorkspacePlanningAccess('READ'),
  validate(getFinancialPlanningSnapshotSchema, { source: 'params' }),
  getFinancialPlanningSnapshot
);
router.post(
  '/budgets/planning-analysis/snapshots',
  requireWorkspacePlanningAccess('MANAGE'),
  validate(confirmFinancialPlanningAnalysisSchema, { source: 'body' }),
  confirmFinancialPlanningAnalysis
);

router.get(
  '/dashboard/monthly',
  validate(getFinancialDashboardMonthlySchema, { source: 'query' }),
  getFinancialDashboardMonthly
);
router.get('/dashboard/structural', getFinancialDashboardStructural);
// Read-only scenario: no preference, budget, snapshot or transaction is mutated.
router.post('/dashboard/forecast', validate(financialForecastSchema), getFinancialForecast);
router.get(
  '/dashboard/history',
  validate(getFinancialDashboardHistorySchema, { source: 'query' }),
  getFinancialDashboardHistory
);

router.get('/transactions/autocomplete', validate(autocompleteQuerySchema), getTransactionAutocomplete);
router.post('/transactions', validate(createTransactionSchema), requireTransactionAccountAccess(), createTransaction);
router.get('/transactions', validate(listTransactionsSchema), getTransactions);
router.get('/transactions/:id', requireExistingTransactionAccountAccess(), getTransactionById);
router.put('/transactions/:id', requireExistingTransactionAccountAccess(), validate(updateTransactionSchema), requireTransactionAccountAccess(), updateTransaction);
router.patch('/transactions/:id/status', requireExistingTransactionAccountAccess(), validate(updateTransactionStatusSchema), updateTransactionStatus);
router.patch('/transactions/:id/archive', requireExistingTransactionAccountAccess(), archiveTransaction);
router.patch('/transactions/:id/unarchive', requireExistingTransactionAccountAccess(), unarchiveTransaction);
router.delete('/transactions/:id', requireExistingTransactionAccountAccess(), deleteTransaction);

router.post('/fixed-transactions', requireTransactionAccountAccess(), validate(createFixedTransactionSchema), createFixedTransaction);
router.get('/fixed-transactions', validate(listFixedTransactionsSchema), listFixedTransactions);
router.put('/fixed-transactions/:id', validate(updateFixedTransactionSchema), updateFixedTransaction);
router.delete('/fixed-transactions/:id', deleteFixedTransaction);
router.patch('/fixed-transactions/:id/cancel', cancelFixedTransaction);
router.post('/fixed-transactions/:id/materialize', validate(materializeFixedTransactionSchema), materializeFixedTransactionOccurrence);
router.post('/fixed-transactions/:id/archive', validate(materializeFixedTransactionSchema), archiveFixedTransactionOccurrence);

router.use('/reports/financial-account-movement', financialAccountMovementRoutes);
router.get('/summary', getFinancialSummary);

export default router;
