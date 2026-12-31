export interface BankItem {
  id: number; date: string; amount: string; description: string; activeGroupId?: number | null; ignoredAt?: string | null; ignoredBy?: number | null;
  openFinance?: { descriptionRaw: string | null; category: string | null; merchant: string | null } | null;
}
export interface BankCreateSuggestion {
  suggestedDescription: string | null;
  suggestedCategoryId?: number | null;
  suggestionCount?: number;
  historyReason?: string;
}
export interface BankTransaction {
  id: number; description: string; amount: string; date: string; effectiveDate?: string | null; dueDate?: string | null;
  status: string; type: string; version: string;
}
export interface BankCandidate {
  key: string; itemIds: number[]; items: BankItem[]; transactions: BankTransaction[];
  amount: string; difference: string; score: number; reason: string; source: 'RULE' | 'HISTORY' | 'AI'; model?: string;
  historyReason?: string;
  confidence?: { level: 'HIGH' | 'MEDIUM_HIGH' | 'MEDIUM_LOW' | 'LOW'; reasons: string[] };
  feedbackToken?: string;
}
export type BankAssessment = 'CANDIDATES' | 'POSSIBLE_MISSING' | 'INCOMPLETE';
export type BankDiagnosis = 'READY' | 'AMBIGUOUS' | 'AMOUNT_DIFFERENCE' | 'DATE_DIFFERENCE' | 'SETTLEMENT' | 'GROUPED' | 'MISSING' | 'INCOMPLETE';
export interface BankDiagnostics {
  cutoffDate: string | null; fileName: string | null; statementClosing: string | null; cashClosing: string | null; difference: string | null;
  pendingStatementNet: string; unmatchedCashNet: string | null; ignoredNet: string; warnings: string[];
}
export type BankConfidenceLevel = NonNullable<BankCandidate['confidence']>['level'];
export interface BankLinkChange {
  items: BankItem[];
  transactions: Array<{ id: number; date: string; amount: string; description: string }>;
  historyDescriptions: string[];
  groups: Array<{ id: number; itemIds: number[]; transactionIds: number[] }>;
}
export interface BankSearchResult {
  diagnosis?: BankDiagnosis;
  searchWindowDays?: number;
  itemId: number;
  candidates: BankCandidate[];
  cacheId?: number;
  aiMessage?: string;
  limited?: boolean;
  error?: string;
  assessment?: BankAssessment;
  dependencies?: { itemIds: number[]; transactionIds: number[] };
}
export interface BankMonth { id: number; month: string; status: 'OPEN' | 'COMPLETED'; completedAt?: string | null }
export interface BankImport {
  id: number; fileName: string; bank: string; format: string; bankAccount: string | null; createdAt: string;
  metadata: { startDate: string | null; endDate: string | null; openingBalance: string | null; closingBalance: string | null; balanceDate: string | null; warnings?: string[] };
}
export interface BankWorkspace {
  account: { id: number; name: string; isActive: boolean }; month: string; session: BankMonth | null;
  openFinance?: { bankName: string; maskedNumber: string | null } | null;
  items: BankItem[]; page: number; pageSize: number; total: number;
  summary: { total: number; pending: number; confirmed: number; ignored: number; credits: string; debits: string; unmatchedTransactions: number; restrictedTransactions: number };
  imports: BankImport[]; history: BankMonth[];
}
export interface BankOpenFinancePreview {
  token: string; month: string; bankName: string;
  credits: string; debits: string; closingBalance: string | null; balanceDate: string | null;
  movements: Array<{
    id: string; date: string; amount: string; description: string; category: string | null; descriptionRaw: string | null;
    status: 'NEW' | 'EXISTING' | 'REVIEW'; reason?: string;
  }>;
  warnings: string[];
}
export interface BankPreview {
  overlap?: { token: string; conflicts: string[] };
  bank: string; format: string; accountNumber: string | null; startDate: string | null; endDate: string | null;
  openingBalance: string | null; closingBalance: string | null; balanceDate: string | null;
  inMonth: number; outsideCount: number; total: number; existing: number; credits: string; debits: string;
  sample: BankItem[]; outside: BankItem[]; warnings: string[];
}
export interface BankAuditGroup {
  id: number; status: string; createdAt: string; createdBy: number; note?: string;
  items: Array<{ item: BankItem }>;
  transactions: Array<{ id: number; restricted?: boolean; originalTransactionId?: number; snapshot?: BankTransaction; transaction?: BankTransaction | null }>;
}
export interface BankAudit { groups: BankAuditGroup[]; total: number; page: number; pageSize: number; events: Array<{ id: number; action: string; createdAt: string; userId: number | null; details?: { itemId?: number; description?: string } | null }> }
export const bankCurrency = (amount: string | number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(amount));
export const bankDate = (value: string) => value.slice(0, 10).split('-').reverse().join('/');
export const bankTimestamp = (value: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
export const bankTotal = (items: Array<{ amount: string }>) => items.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0) / 100;
