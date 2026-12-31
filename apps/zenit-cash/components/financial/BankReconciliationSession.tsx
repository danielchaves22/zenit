import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Scale, Upload, RefreshCw, ArrowLeft } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmationModal } from '@/components/ui/ConfirmationModal';
import { InfoModalButton } from '@/components/ui/InfoModalButton';
import { AutocompleteInput, type AutocompleteSuggestion } from '@/components/ui/AutoCompleteInput';
import { useToast } from '@/components/ui/ToastContext';
import CategorySelect, { type CategoryOption, orderCategoriesForSelect } from './CategorySelect';
import BankOpenFinanceImport from './BankOpenFinanceImport';
import BankOpenFinanceSource from './BankOpenFinanceSource';
import BankMatchReview from './BankMatchReview';
import BankBatchReview, { BankBatchSnapshot } from './BankBatchReview';
import { bankBatchSnapshot } from '@/lib/bank-reconciliation-batch';
import BankMatchSuggestions from './BankMatchSuggestions';
import { BankMovementSearchStatus } from './BankMatchConfidence';
import BankGuidedQueue from './BankGuidedQueue';
import BankReconciliationBalance from './BankReconciliationBalance';
import { useBankRuleSearch } from '@/hooks/useBankRuleSearch';
import { BankComputedFilter, useBankFilteredSearch } from '@/hooks/useBankFilteredSearch';
import { BankAudit, BankCandidate, BankCreateSuggestion, BankItem, BankLinkChange, BankPreview, BankSearchResult, BankTransaction, BankWorkspace, bankCurrency, bankDate, bankTimestamp, bankTotal } from '@/lib/bank-reconciliation';

const fieldClass = 'rounded border border-border-strong bg-background px-3 py-2 text-sm text-text disabled:opacity-50';
const panelClass = 'p-0 min-w-0 [&>div]:flex [&>div]:h-full [&>div]:min-h-0 [&>div]:flex-col [&>div]:p-4';
const emptyItems: BankItem[] = [];
const errorMessage = (error: any) => error.response?.data?.error || error.response?.data?.errors?.[0]?.message || 'Não foi possível concluir a operação.';
const eventLabels: Record<string, string> = { IMPORT: 'Extrato importado', CONFIRM: 'Correspondência confirmada', UNDO: 'Vínculo desfeito', COMPLETE: 'Mês concluído', REOPEN: 'Mês reaberto', IGNORE_ITEM: 'Movimento ignorado', RESTORE_ITEM: 'Movimento voltou para conferência', TRANSACTION_CHANGED: 'Lançamento alterado: revisão necessária', NEW_STATEMENT_ITEMS: 'Novos itens: mês reaberto', MONTH_TRANSACTIONS_CHANGED: 'Movimentação do mês alterada: revisão necessária' };
type BankCategoryOption = CategoryOption & { type: string };

function Pagination({ page, total, size, disabled, onChange }: { page: number; total: number; size: number; disabled?: boolean; onChange: (page: number) => void }) {
  return <div className="mt-4 flex items-center justify-between gap-2 text-sm text-text-muted">
    <span>{total} registro(s) · Página {page} de {Math.max(1, Math.ceil(total / size))}</span>
    <div className="flex gap-2"><Button variant="outline" disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}>Anterior</Button><Button variant="outline" disabled={disabled || page * size >= total} onClick={() => onChange(page + 1)}>Próxima</Button></div>
  </div>;
}

export interface BankReconciliationSessionProps { accountId: number; month: string; onMonthChange: (month: string) => void; initialFocusId?: number; initialPage?: number; initialFilter?: string }

// Shared imports, financial commands and history survive removal of the classic presentation.
export default function BankReconciliationSession({ accountId, month, onMonthChange, initialFocusId, initialPage = 1, initialFilter, experience = 'classic' }: BankReconciliationSessionProps & { experience?: 'classic' | 'guided' }) {
  const guided = experience === 'guided';
  const { addToast } = useToast();
  const [data, setData] = useState<BankWorkspace | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [tab, setTab] = useState<'statement' | 'transactions' | 'audit'>('statement');
  const [page, setPage] = useState(guided ? initialPage : 1), [filter, setFilter] = useState(guided ? initialFilter || 'PENDING' : 'ALL');
  const [selected, setSelected] = useState<BankItem[]>([]);
  const [groupResults, setGroupResults] = useState<BankSearchResult[]>([]), [suggesting, setSuggesting] = useState(false);
  const [usingAi, setUsingAi] = useState(false);
  const [suggestionMessage, setSuggestionMessage] = useState(''), [searchAsGroup, setSearchAsGroup] = useState(false);
  const [searchProgress, setSearchProgress] = useState(0);
  const [review, setReview] = useState<{ items: BankItem[]; transactions: BankTransaction[]; candidate?: BankCandidate; cacheId?: number } | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [batchReview, setBatchReview] = useState<BankBatchSnapshot | null>(null), [batchError, setBatchError] = useState('');
  const [savingLinks, setSavingLinks] = useState(false);
  const [upload, setUpload] = useState<{ fileName: string; fileBase64: string; preview: BankPreview; overlapConfirmed?: boolean } | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [transactions, setTransactions] = useState<{ items: BankTransaction[]; total: number }>({ items: [], total: 0 });
  const [transactionPage, setTransactionPage] = useState(1), [search, setSearch] = useState(''), [searchDraft, setSearchDraft] = useState(''), [days, setDays] = useState(0);
  const [manual, setManual] = useState<BankTransaction[]>([]);
  const [audit, setAudit] = useState<BankAudit | null>(null), [auditPage, setAuditPage] = useState(1);
  const [undoId, setUndoId] = useState<number | null>(null), [undoNote, setUndoNote] = useState('');
  const [creating, setCreating] = useState(false), [description, setDescription] = useState(''), [createDate, setCreateDate] = useState('');
  const createDescriptionEdited = useRef(false);
  const [createSuggestion, setCreateSuggestion] = useState<BankCreateSuggestion | null>(null);
  const [categoryId, setCategoryId] = useState(''), [transfer, setTransfer] = useState(false), [transferAccountId, setTransferAccountId] = useState('');
  const [categories, setCategories] = useState<BankCategoryOption[]>([]);
  const [accounts, setAccounts] = useState<Array<{ id: number; name: string; type: string; isActive: boolean }>>([]);
  const fileRef = useRef<HTMLInputElement>(null), generation = useRef(0), loadGeneration = useRef(0), alive = useRef(true);
  const selectAllRef = useRef<HTMLInputElement>(null), searchAbort = useRef<AbortController>();
  const base = `/financial/accounts/${accountId}/${guided ? 'reconciliation-v2' : 'reconciliation'}/${month}`;
  const closed = data?.session?.status === 'COMPLETED';
  const computedMode = ['MISSING', 'HIGH', 'MEDIUM_HIGH', 'MEDIUM_LOW', 'LOW', ...(guided ? ['READY', 'AMBIGUOUS', 'AMOUNT_DIFFERENCE', 'DATE_DIFFERENCE', 'SETTLEMENT', 'GROUPED', 'INCOMPLETE'] : [])].includes(filter);
  const ruleSearch = useBankRuleSearch(base, data?.items || emptyItems, !!data && !closed && (!busy || savingLinks) && !loading && tab === 'statement' && !computedMode, selected.map(i => i.id), `${filter}:${page}`);
  const filteredSearch = useBankFilteredSearch(base, page, computedMode ? filter as BankComputedFilter : 'MISSING', !!data && !closed && (!busy || savingLinks) && !loading && tab === 'statement' && computedMode);
  const displayedItems = computedMode ? filteredSearch.items : data?.items || emptyItems;
  const searchRows = computedMode ? filteredSearch.rows : ruleSearch.rows;
  const results = searchAsGroup ? groupResults : selected.flatMap(item => searchRows[item.id]?.result ? [searchRows[item.id].result!] : []);
  const selectedTotal = bankTotal(selected);
  const createTransactionType = transfer ? 'TRANSFER' : selectedTotal < 0 ? 'EXPENSE' : 'INCOME';
  const availableCreateCategories = categories.filter(category => category.type === createTransactionType);
  const createFormIncomplete = !description.trim() || !createDate || (transfer ? !transferAccountId : !categoryId);
  const eligibleItems = displayedItems.filter(item => !item.activeGroupId && !item.ignoredAt);
  const allPageSelected = eligibleItems.length > 0 && eligibleItems.every(item => selected.some(s => s.id === item.id));
  const groupAllowed = selected.length > 0 && selected.length <= 20 && new Set(selected.map(item => Math.sign(Number(item.amount)))).size === 1;
  const createItemId = creating && selected.length === 1 ? selected[0].id : null;
  const fromOpenFinance = !!createItemId && !!selected[0]?.openFinance;
  const suggestedCategory = createSuggestion?.suggestedCategoryId && !transfer
    ? orderCategoriesForSelect(availableCreateCategories).find(row => row.category.id === createSuggestion.suggestedCategoryId) : null;
  const historyReason = !transfer ? createSuggestion?.historyReason : undefined;
  const suggestedText = fromOpenFinance && !(transfer && createSuggestion?.historyReason) && createSuggestion?.suggestedDescription?.slice(0, 255);
  const canApplyDescription = suggestedText && suggestedText !== description;
  const canApplyCategory = suggestedCategory && categoryId !== String(suggestedCategory.category.id);
  useEffect(() => {
    if (createItemId === null) return;
    const abort = new AbortController();
    api.get<BankCreateSuggestion>(`${base}/items/${createItemId}/description-suggestion`, { signal: abort.signal })
      .then(({ data: suggestion }) => {
        if (abort.signal.aborted) return;
        setCreateSuggestion(suggestion);
        if (!fromOpenFinance && !createDescriptionEdited.current && suggestion.suggestedDescription) {
          setDescription(suggestion.suggestedDescription.slice(0, 255));
        }
      })
      .catch(() => { /* The statement description remains available when history cannot be loaded. */ });
    return () => abort.abort();
  }, [base, createItemId, fromOpenFinance]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++; searchAbort.current?.abort(); }; }, []);
  useEffect(() => { if (selectAllRef.current) selectAllRef.current.indeterminate = !allPageSelected && eligibleItems.some(item => selected.some(s => s.id === item.id)); }, [allPageSelected, eligibleItems, selected]);

  const refresh = useCallback(async (silent = false) => {
    const requestId = ++loadGeneration.current;
    if (!silent) setLoading(true); setError('');
    try {
      const response = await api.get<BankWorkspace>(base, { params: { page: computedMode ? 1 : page, filter: computedMode ? 'PENDING' : filter } });
      if (alive.current && requestId === loadGeneration.current) setData(response.data);
    } catch (e) { if (alive.current && requestId === loadGeneration.current) setError(silent ? `A alteração foi salva, mas não foi possível atualizar o resumo. ${errorMessage(e)}` : errorMessage(e)); }
    finally { if (!silent && alive.current && requestId === loadGeneration.current) setLoading(false); }
  }, [base, page, filter, computedMode]);
  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (tab !== 'transactions') return;
    const abort = new AbortController();
    setLoading(true);
    api.get(`${base}/transactions`, { params: { page: transactionPage, search, days }, signal: abort.signal })
      .then(response => { setTransactions(response.data); setError(''); })
      .catch(e => { if (!abort.signal.aborted) setError(errorMessage(e)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [base, tab, transactionPage, search, days, data]);
  useEffect(() => {
    if (tab !== 'audit') return;
    const abort = new AbortController();
    api.get<BankAudit>(`${base}/audit`, { params: { page: auditPage }, signal: abort.signal }).then(response => setAudit(response.data))
      .catch(e => { if (!abort.signal.aborted) setError(errorMessage(e)); });
    return () => abort.abort();
  }, [base, tab, auditPage, data]);

  function changeSelection(items: BankItem[]) {
    generation.current++; searchAbort.current?.abort(); setSuggesting(false); setSelected(items); setGroupResults([]); setSuggestionMessage(''); setManual([]); setCreating(false); setSearchAsGroup(false); setSearchProgress(0);
  }
  function toggleItem(item: BankItem) {
    if (selected.some(i => i.id === item.id)) changeSelection(selected.filter(i => i.id !== item.id));
    else if (selected.length < 50) changeSelection([...selected, item]);
    else addToast('Selecione até 50 movimentos por busca.', 'error');
  }
  async function suggest(useAi = false, searchItems = selected, asGroup = searchAsGroup) {
    if (useAi && searchItems.some(item => item.openFinance)) return;
    const explicitRow = searchItems.length === 1 ? searchRows[searchItems[0].id] : undefined;
    if (busy || suggesting || closed || !searchItems.length || (useAi && !(guided ? explicitRow?.status === 'done' && ['MEDIUM_LOW', 'LOW'].includes(explicitRow.result?.candidates[0]?.confidence?.level || '') : canRequestAi))) return;
    const requestId = ++generation.current;
    searchAbort.current?.abort();
    const abort = new AbortController(); searchAbort.current = abort;
    setSuggesting(true); setUsingAi(useAi); setSuggestionMessage(''); setGroupResults([]); setSearchProgress(0);
    try {
      if (asGroup) {
        const response = await api.post(`${base}/suggestions`, { itemIds: searchItems.map(i => i.id), useAi: false }, { signal: abort.signal, timeout: 45000 });
        if (generation.current !== requestId) return;
        setGroupResults([{ itemId: searchItems[0].id, ...response.data }]); setSearchProgress(searchItems.length);
      } else {
        for (let offset = 0; offset < searchItems.length; offset += 5) {
          const batch = searchItems.slice(offset, offset + 5);
          const needed = batch.filter(item => useAi || !searchRows[item.id]?.result || searchRows[item.id].status === 'error');
          if (!needed.length) { setSearchProgress(offset + batch.length); continue; }
          const response = await api.post<{ results: BankSearchResult[] }>(`${base}/suggestions/batch`, { itemIds: needed.map(i => i.id), useAi }, { signal: abort.signal, timeout: 45000 });
          if (generation.current !== requestId) return;
          ruleSearch.storeResults(response.data.results); filteredSearch.storeResults(response.data.results); setSearchProgress(offset + batch.length);
        }
      }
    } catch (e) { if (generation.current === requestId) setSuggestionMessage(errorMessage(e)); }
    finally { if (alive.current && generation.current === requestId) setSuggesting(false); }
  }
  const focusedRow = selected.length === 1 ? searchRows[selected[0].id] : undefined;
  const canRequestAi = !loading && !searchAsGroup && focusedRow?.status === 'done' && !focusedRow.result?.error
    && focusedRow.result?.assessment !== 'POSSIBLE_MISSING' && !!focusedRow.result?.candidates.length;
  const selectedSearchesDone = selected.length > 0 && selected.every(item => searchRows[item.id]?.status === 'done' && !searchRows[item.id]?.result?.error) && !suggesting;

  function applyConfirmedChange(change: BankLinkChange) {
    const linked = new Map(change.items.map(item => [item.id, item]));
    setData(current => current ? { ...current, items: current.items.map(item => linked.get(item.id) || item) } : current);
    setSelected(current => current.filter(item => !linked.has(item.id)));
    ruleSearch.applyChange(change); filteredSearch.applyChange(change);
    setManual([]); setCreating(false); setGroupResults([]); setSearchAsGroup(false);
  }

  async function mutate(path: string, payload: unknown, message: string) {
    generation.current++; searchAbort.current?.abort(); setSuggesting(false);
    setSavingLinks(path === 'transactions' || (path.endsWith('/ignored') && (payload as { ignored: boolean }).ignored)); setBusy(true); setError('');
    try {
      const response = await api.post<{ change?: BankLinkChange }>(`${base}/${path}`, payload); if (!alive.current) return false;
      if (response.data.change) { applyConfirmedChange(response.data.change); await refresh(true); }
      else { ruleSearch.invalidate(); filteredSearch.invalidate(); if (computedMode) setPage(1); changeSelection([]); await refresh(); }
      addToast(message); return true;
    }
    catch (e) { if (alive.current) { setError(errorMessage(e)); addToast(errorMessage(e), 'error'); } return false; }
    finally { if (alive.current) { setBusy(false); setSavingLinks(false); } }
  }
  async function readFile(file?: File) {
    if (!file) return;
    setUpload(null);
    if (file.size > 5_000_000 || !/\.(csv|ofx)$/i.test(file.name)) { setError('Selecione um arquivo OFX ou CSV de até 5 MB.'); return; }
    setBusy(true); setError('');
    try {
      const fileBase64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = reject; reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(file); });
      const response = await api.post<BankPreview>(`${base}/preview`, { fileBase64, fileName: file.name });
      if (alive.current) setUpload({ fileBase64, fileName: file.name, preview: response.data });
    } catch (e) { if (alive.current) setError(errorMessage(e)); }
    finally { if (alive.current) setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }
  function importedOpenFinance({ created, reused }: { created: number; reused: number }) {
    changeSelection([]);
    ruleSearch.invalidate();
    filteredSearch.invalidate();
    setTab('statement');
    setUpload(null);
    setPage(1);
    setFilter('PENDING');
    if (page === 1 && filter === 'PENDING') void refresh();
    addToast(`Open Finance · Movimentos importados para conferência ${created}${reused ? ` · Já registrados ${reused}` : ''}`);
  }
  async function confirmReview(settlePending: boolean, settlementDate: string, note: string) {
    if (!review) return;
    generation.current++; searchAbort.current?.abort(); setSuggesting(false);
    setSavingLinks(true); setBusy(true); setReviewError('');
    try {
      const response = await api.post<{ id: number; change: BankLinkChange }>(`${base}/confirm`, { itemIds: review.items.map(i => i.id), transactions: review.transactions.map(t => ({ id: t.id, version: t.version })),
        settlePending, settlementDate: settlePending ? settlementDate : undefined, note, cacheId: review.cacheId, candidateKey: review.candidate?.key, feedbackToken: review.candidate?.feedbackToken });
      if (!alive.current) return;
      applyConfirmedChange(response.data.change); setReview(null);
      setTab('statement'); addToast('Correspondência confirmada e salva.'); await refresh(true);
    } catch (e) { if (alive.current) setReviewError(errorMessage(e)); }
    finally { if (alive.current) { setBusy(false); setSavingLinks(false); } }
  }
  async function confirmBatch() {
    if (!batchReview?.candidates.length) return;
    setSavingLinks(true); setBusy(true); setBatchError('');
    try {
      const response = await api.post<{ confirmed: number; change: BankLinkChange }>(`${base}/confirm/batch`, { matches: batchReview.candidates.map(candidate => ({
        itemId: candidate.itemIds[0], transaction: { id: candidate.transactions[0].id, version: candidate.transactions[0].version }, feedbackToken: candidate.feedbackToken
      })) }, { timeout: 60000 });
      if (!alive.current) return;
      applyConfirmedChange(response.data.change); setBatchReview(null); addToast(`${response.data.confirmed} vínculo(s) confirmado(s).`); await refresh(true);
    } catch (e) { if (alive.current) setBatchError(`${errorMessage(e)} Volte à lista e atualize as sugestões antes de revisar novamente.`); }
    finally { if (alive.current) { setBusy(false); setSavingLinks(false); } }
  }
  async function beginCreate(items = selected) {
    const sameSelection = items.length === selected.length && items.every((item, index) => item.id === selected[index].id);
    if (!items.length || (creating && sameSelection)) return;
    if (!sameSelection) changeSelection(items);
    const selectionGeneration = generation.current;
    setBusy(true);
    try {
      const [categoryResponse, accountResponse] = await Promise.all([api.get('/financial/categories'), api.get('/financial/accounts')]);
      if (!alive.current || generation.current !== selectionGeneration) return;
      setCategories((categoryResponse.data || []).filter((category: any) => category.isActive !== false).map((category: any) => ({
        id: category.id,
        name: category.name,
        color: category.color || '#6b7280',
        icon: category.icon,
        isDefault: category.isDefault,
        parentId: category.parentId,
        type: category.type
      })));
      setAccounts(accountResponse.data || []);
      createDescriptionEdited.current = false;
      setCreateSuggestion(null);
      setDescription(items.map(i => i.description).join(' / ').slice(0, 255)); setCreateDate(items[0].date.slice(0, 10));
      setCategoryId(''); setTransfer(false); setTransferAccountId(''); setCreating(true);
    } catch (e) { setError(errorMessage(e)); }
    finally { if (alive.current) setBusy(false); }
  }

  function editCreateDescription(value: string) {
    createDescriptionEdited.current = true;
    setDescription(value);
  }

  async function fetchCreateDescriptionSuggestions(query: string): Promise<AutocompleteSuggestion[]> {
    if (query.trim().length < 3) return [];
    try {
      const response = await api.get('/financial/transactions/autocomplete', { params: { q: query, type: createTransactionType } });
      return response.data.suggestions || [];
    } catch (suggestionError) {
      console.error('Error fetching bank reconciliation description suggestions:', suggestionError);
      return [];
    }
  }

  function handleCreateSuggestionSelect(suggestion: AutocompleteSuggestion) {
    editCreateDescription(suggestion.description);
    if (transfer || suggestion.categoryId == null) return;
    const suggestedCategoryId = String(suggestion.categoryId);
    if (availableCreateCategories.some(category => String(category.id) === suggestedCategoryId)) setCategoryId(suggestedCategoryId);
  }

  async function rejectCandidate(candidate: BankCandidate) {
    setBusy(true);
    try {
      await api.post(`${base}/reject`, { itemIds: candidate.itemIds, transactions: candidate.transactions.map(t => ({ id: t.id, version: t.version })), feedbackToken: candidate.feedbackToken });
      if (!alive.current) return;
      generation.current++; searchAbort.current?.abort(); setSuggesting(false); ruleSearch.reject(candidate.key);
      filteredSearch.recheck(candidate.itemIds);
      setGroupResults(current => guided ? [] : current.map(result => ({ ...result, candidates: result.candidates.filter(c => c.key !== candidate.key) })));
      if (guided && searchAsGroup) setSuggestionMessage('Correspondência rejeitada. Use Comparar pela soma para atualizar o agrupamento.');
      addToast('Correspondência rejeitada.');
    } catch (e) { if (alive.current) setError(errorMessage(e)); }
    finally { if (alive.current) setBusy(false); }
  }

  const openFinanceImport = data?.openFinance && data.account.id === accountId && data.month === month &&
    <BankOpenFinanceImport key={base} account={data.account} month={month} link={data.openFinance} closed={closed}
      disabled={busy || loading || creating || !!upload || suggesting} onImported={importedOpenFinance} />;

  return <div className="flex flex-col gap-3 text-text">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
      <div><Link href="/financial/accounts" className="mb-2 inline-flex items-center gap-1 text-sm text-text-muted hover:text-text"><ArrowLeft size={15} /> Contas</Link>
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold text-text"><Scale size={25} /> {guided ? 'Nova conciliação' : 'Conciliação bancária'}{guided && <span className="rounded-full border border-tone-blue/30 px-2 py-0.5 text-xs font-medium text-tone-blue">Beta</span>}</h1>
        <p className="mt-1 text-text-muted">{data?.account.name || 'Carregando conta…'} · Seu progresso é salvo a cada confirmação.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {!busy && !creating && !upload && !review && !batchReview && <Link className="rounded-lg border border-border-strong px-3 py-2 text-sm text-tone-blue" href={`/financial/accounts/${accountId}/${guided ? 'reconciliation' : 'reconciliation-v2'}?month=${month}`}>{guided ? 'Usar conciliação atual' : 'Experimentar nova conciliação'}</Link>}
        <label className="text-sm">Mês de referência<input aria-label="Mês de referência" type="month" value={month} min="2000-01" max="2200-12" disabled={busy || guided && (creating || !!upload)} onChange={e => { if (e.target.value) onMonthChange(e.target.value); }} className={`${fieldClass} ml-2`} /></label>
        <Button variant="outline" disabled={busy || loading || guided && creating} onClick={() => { changeSelection([]); ruleSearch.invalidate(); filteredSearch.invalidate(); if (computedMode) setPage(1); void refresh(); }} aria-label="Atualizar conciliação"><RefreshCw size={16} /></Button>
      </div>
    </div>
    {error && <div role="alert" className="rounded-lg border border-tone-red/25 bg-tone-red-soft p-4 text-tone-red">{error}</div>}
    {data && <>
      {guided && <><p className="text-xs text-text-muted">Mesmo progresso da versão atual: extratos e decisões são compartilhados.</p><BankReconciliationBalance base={base} revision={data} /></>}
      {!guided && <div className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-5">
        {[['Itens do extrato', data.summary.total], ['Conciliados', data.summary.confirmed], ['Ignorados', data.summary.ignored ?? 0], ['Itens para conferir', data.summary.pending], ['Liquidados sem vínculo', data.summary.unmatchedTransactions]].map(([label, value]) =>
          <Card key={label} className="p-0"><div className="flex items-center justify-between gap-2 px-3 py-2"><p className="text-xs text-text-muted">{label}</p><p className="text-xl font-semibold text-text">{value}</p></div></Card>)}
      </div>}
      {data.summary.restrictedTransactions > 0 && <p role="status" className="rounded border border-tone-amber/25 p-3 text-sm text-tone-amber">Há {data.summary.restrictedTransactions} lançamento(s) sem vínculo nesta conta que exigem acesso à outra conta envolvida. Um usuário com esse acesso precisa revisá-los antes da conclusão do mês.</p>}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2">
        {guided ? <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm"><span><strong>{data.summary.pending}</strong> para conferir</span><span className="text-text-muted"><strong>{data.summary.confirmed}</strong> conciliados · <strong>{data.summary.ignored}</strong> ignorados</span></div>
          : <p className="text-sm">Entradas no extrato: <strong className="text-tone-emerald">{bankCurrency(data.summary.credits)}</strong><span className="mx-3">·</span>Saídas: <strong>{bankCurrency(data.summary.debits)}</strong></p>}
        {(closed || data.summary.total > 0) && openFinanceImport}
        {closed ? <div className="flex flex-wrap items-center gap-3"><span className="flex items-center gap-1 text-tone-emerald"><CheckCircle2 size={17} /> Mês concluído</span><Button variant="outline" disabled={busy} onClick={() => void mutate('status', { status: 'OPEN' }, 'Mês reaberto.')}>Reabrir mês</Button></div>
          : <div className="flex flex-wrap items-center gap-2">{!!data.summary.total && (guided ? <details className="text-xs text-text-muted"><summary className="cursor-pointer">Mais ações</summary><Button variant="outline" disabled={busy || creating} onClick={() => setResetOpen(true)}>Reiniciar conciliação</Button></details> : <Button variant="outline" disabled={busy} onClick={() => setResetOpen(true)}>Reiniciar conciliação</Button>)}<Button disabled={busy || suggesting || guided && creating || !data.summary.total || !!data.summary.pending || !!data.summary.unmatchedTransactions} title="Os movimentos do extrato precisam estar conciliados ou ignorados, e os lançamentos liquidados do mês precisam estar vinculados." className="disabled:opacity-40" onClick={() => void mutate('status', { status: 'COMPLETED' }, 'Conciliação do mês concluída.')}>Concluir mês</Button></div>}
      </div>
      {!closed && (!data.summary.total || guided && upload !== null) && <Card className="shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3"><div>
          <div className="flex items-center gap-2">
            <h2 className="font-semibold text-text">Importar extrato da conta</h2>
            <InfoModalButton modalTitle="Sobre a importação do extrato" buttonLabel="Ajuda sobre a importação do extrato">
              <p>A importação registra o extrato para conferência. Os vínculos com os lançamentos financeiros serão revisados depois.</p>
              <p>Nenhum lançamento financeiro é criado ou alterado ao iniciar a conciliação.</p>
            </InfoModalButton>
          </div>
          <p className="mt-1 text-sm text-text-muted">Nubank ou Bradesco · OFX e CSV · até 5 MB.</p>
        </div>
          <div className="flex flex-wrap items-center gap-2">
            {!data.summary.total && openFinanceImport}
            <label className={`relative inline-flex cursor-pointer items-center gap-2 rounded border border-border-strong px-3 py-2 focus-within:ring-2 focus-within:ring-accent ${busy ? 'opacity-40' : 'hover:border-blue-500'}`}><Upload size={16} /> Selecionar arquivo<input ref={fileRef} aria-label="Selecionar extrato OFX ou CSV" type="file" accept=".ofx,.csv" disabled={busy || !data.account.isActive} onChange={e => void readFile(e.target.files?.[0])} className="sr-only" /></label>
          </div>
        </div>
        {!data.account.isActive && <p className="mt-3 text-tone-amber">Ative a conta para importar novos extratos.</p>}
        {upload && <div className="mt-5 space-y-3 border-t border-border pt-4">
          <h3 className="font-semibold">Confira antes de importar: {upload.fileName}</h3>
          <p className="text-sm">Banco: {upload.preview.bank} · Conta no extrato: {upload.preview.accountNumber || 'não informada no arquivo'} · Conta escolhida: <strong>{data.account.name}</strong></p>
          <p className="text-sm">{upload.preview.inMonth} movimento(s) em {month.split('-').reverse().join('/')} · {upload.preview.existing} já importado(s) no arquivo.</p>
          {upload.preview.startDate && upload.preview.endDate && <p className="text-sm">Período informado: {bankDate(upload.preview.startDate)} a {bankDate(upload.preview.endDate)}</p>}
          <p className="text-sm">Entradas: {bankCurrency(upload.preview.credits)} · Saídas: {bankCurrency(upload.preview.debits)}</p>
          {upload.preview.openingBalance !== null && <p className="text-sm">Saldo anterior informado: {bankCurrency(upload.preview.openingBalance)}</p>}
          {upload.preview.closingBalance !== null && <p className="text-sm">Saldo final informado: {bankCurrency(upload.preview.closingBalance)}</p>}
          {upload.preview.warnings.map(warning => <p key={warning} className="text-sm text-tone-amber">{warning}</p>)}
          {upload.preview.overlap && <section className="rounded border border-tone-amber/30 p-3 text-sm">
            <p className="font-semibold">Possíveis duplicatas com o Open Finance</p>
            <ul className="my-2 max-h-40 overflow-y-auto break-words">{upload.preview.overlap.conflicts.map((row, i) => <li key={i}>{row}</li>)}</ul>
            <label className="flex items-start gap-2"><input type="checkbox" checked={!!upload.overlapConfirmed}
              onChange={event => setUpload({ ...upload, overlapConfirmed: event.target.checked })} />
              Conferi que são movimentos diferentes e quero importar os itens do arquivo.</label>
          </section>}
          {!!upload.preview.outsideCount && <details className="rounded border border-tone-amber/25 p-3 text-sm"><summary className="cursor-pointer text-tone-amber">{upload.preview.outsideCount} movimento(s) fora do mês: serão preservados para os respectivos meses.</summary>
            {upload.preview.outside.map((item, index) => <p key={index} className="mt-2 break-words">{bankDate(item.date)} · {item.description} · {bankCurrency(item.amount)}</p>)}</details>}
          <details className="text-sm"><summary className="cursor-pointer">Amostra dos primeiros movimentos</summary>{upload.preview.sample.map((item, index) => <p key={index} className="mt-2 break-words">{bankDate(item.date)} · {item.description} · {bankCurrency(item.amount)}</p>)}</details>
          <p className="text-sm text-text-muted">Ao iniciar, o extrato será salvo para conferência. Nenhum lançamento financeiro será criado ou alterado nesta etapa.</p>
          <div className="flex gap-3"><Button disabled={busy || suggesting || !upload.preview.inMonth || (!!upload.preview.overlap && !upload.overlapConfirmed)}
            onClick={async () => {
              if (await mutate('imports', { fileName: upload.fileName, fileBase64: upload.fileBase64,
                ...(upload.overlapConfirmed && { overlapToken: upload.preview.overlap?.token }) },
              'Conciliação iniciada. A busca de correspondências começará automaticamente.')) { setUpload(null); setTab('statement'); }
            }}>{busy ? 'Iniciando…' : 'Iniciar Conciliação'}</Button><Button variant="outline" disabled={busy} onClick={() => setUpload(null)}>Cancelar</Button></div>
        </div>}
      </Card>}
      <div role="tablist" aria-label="Áreas da conciliação" className="flex shrink-0 flex-wrap gap-2 border-b border-border pb-2">
        {([['statement', guided ? 'Conferir movimentos' : 'Extrato'], ['transactions', 'Lançamentos sem vínculo'], ['audit', 'Histórico']] as const).map(([value, label]) => <button key={value} role="tab" aria-selected={tab === value} disabled={busy || guided && creating} onClick={() => setTab(value)} className={`rounded px-4 py-2 text-sm ${tab === value ? 'bg-blue-600 text-on-solid' : 'text-text-muted hover:bg-surface'}`}>{label}{guided && value === 'transactions' ? ` (${data.summary.unmatchedTransactions})` : ''}</button>)}
        {guided && !closed && data.summary.total > 0 && !upload && <label className="ml-auto cursor-pointer rounded px-3 py-2 text-sm text-tone-blue">Importar outro extrato<input aria-label="Importar outro extrato OFX ou CSV" type="file" accept=".ofx,.csv" className="sr-only" disabled={busy || creating || !data.account.isActive} onChange={e => { void readFile(e.target.files?.[0]); e.target.value = ''; }} /></label>}
      </div>
      {!!selected.length && !closed && tab !== 'statement' && <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded border border-tone-blue/25 bg-tone-blue-soft px-3 py-2">
        <span>{selected.length} item(s) do extrato selecionado(s) · <strong>{bankCurrency(selectedTotal)}</strong></span>
        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => changeSelection([])}>Desmarcar todos</Button><Button variant="outline" disabled={busy || !groupAllowed} onClick={() => setTab('transactions')}>Buscar lançamento manualmente</Button><Button variant="outline" disabled={busy || !groupAllowed} onClick={() => void beginCreate()}>Registrar lançamento faltante</Button></div>
      </div>}
      {creating && <Card headerTitle="Registrar lançamento faltante" headerSubtitle="Confira primeiro se o lançamento já existe. A criação atualizará o saldo e gravará o vínculo na mesma operação.">
        <form className="space-y-4" onSubmit={async e => { e.preventDefault(); if (createFormIncomplete) return; if (await mutate('transactions', { itemIds: selected.map(i => i.id), description, effectiveDate: createDate, categoryId: !transfer && categoryId ? Number(categoryId) : undefined, transferAccountId: transfer && transferAccountId ? Number(transferAccountId) : undefined }, 'Lançamento criado e conciliado.')) setCreating(false); }}>
          {selected.some(item => item.openFinance) && <div className="space-y-2 rounded-lg border border-border bg-background p-3 text-sm">
            {selected.map(item => item.openFinance && <div key={item.id}><p className="break-words font-medium">{item.description}</p><BankOpenFinanceSource item={item} /></div>)}
          </div>}
          <div>
            <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <label htmlFor="bank-reconciliation-description" className="text-sm font-medium text-text-muted">Descrição *</label>
              <span className="text-xs text-text-muted">Digite pelo menos 3 caracteres para buscar no histórico</span>
            </div>
            <AutocompleteInput id="bank-reconciliation-description" required autoFocus maxLength={255} value={description} disabled={busy} onChange={editCreateDescription} onSuggestionSelect={handleCreateSuggestionSelect} fetchSuggestions={fetchCreateDescriptionSuggestions} placeholder="Descrição do lançamento" minLength={3} maxSuggestions={10} />
          </div>
          {(canApplyDescription || canApplyCategory) ?
            <div className="rounded-lg border border-tone-blue/25 bg-tone-blue-soft p-3 text-sm">
              <p className="font-medium">Sugestões do histórico do Cash{!historyReason && createSuggestion?.suggestionCount ? ` · ${createSuggestion.suggestionCount} ${createSuggestion.suggestionCount === 1 ? 'confirmação' : 'confirmações'}` : ''}</p>
              {historyReason && <p className="mt-1 break-words text-xs text-text-muted">{historyReason}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {canApplyDescription && <Button type="button" variant="outline" disabled={busy} onClick={() => editCreateDescription(suggestedText)}>
                  <span className="min-w-0 break-words text-left">Usar descrição · {suggestedText}</span></Button>}
                {canApplyCategory && <Button type="button" variant="outline" disabled={busy} onClick={() => setCategoryId(String(suggestedCategory.category.id))}>
                  <span className="min-w-0 break-words text-left">Usar categoria · {[...suggestedCategory.lineage, suggestedCategory.category.name].join(' / ')}</span></Button>}
              </div>
            </div>
            : historyReason && description === createSuggestion?.suggestedDescription &&
              <p className="break-words text-xs text-text-muted">{historyReason}</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={transfer} disabled={busy} onChange={e => { setTransfer(e.target.checked); if (e.target.checked) setCategoryId(''); else setTransferAccountId(''); }} /> É uma transferência entre minhas contas</label>
          <div className="grid items-end gap-4 md:grid-cols-[minmax(12rem,0.7fr)_minmax(16rem,1.3fr)] lg:grid-cols-[minmax(12rem,0.55fr)_minmax(18rem,1.45fr)_auto]">
            <label className="text-sm font-medium text-text-muted">Data de liquidação *<input required type="date" value={createDate} disabled={busy} onChange={e => setCreateDate(e.target.value)} className={`${fieldClass} mt-1 block min-h-10 w-full`} /></label>
            {transfer ? <label className="text-sm font-medium text-text-muted">Outra conta *<select required value={transferAccountId} disabled={busy} onChange={e => setTransferAccountId(e.target.value)} className={`${fieldClass} mt-1 block min-h-10 w-full`}><option value="">Selecione</option>{accounts.filter(a => a.id !== accountId && a.isActive && a.type !== 'CREDIT_CARD').map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
              : <CategorySelect label="Categoria *" categories={availableCreateCategories} value={categoryId} onChange={setCategoryId} placeholder="Selecione a categoria" emptyLabel="Selecione a categoria" disabled={busy} />}
            <p className="rounded border border-border bg-background px-3 py-2 text-sm md:col-span-2 lg:col-span-1">Valor: <strong>{bankCurrency(selectedTotal)}</strong> · {selectedTotal < 0 ? 'Saída' : 'Entrada'}</p>
          </div>
          <p className="text-sm text-text-muted">Para pagamento de cartão, <Link className="text-tone-blue underline" href="/financial/credit-cards">pague a fatura</Link> e depois vincule o lançamento gerado.</p>
          <div className="flex gap-3"><Button type="submit" disabled={busy || createFormIncomplete}>{busy ? 'Salvando…' : 'Criar e conciliar'}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setCreating(false)}>Cancelar</Button></div>
        </form>
      </Card>}
      {tab === 'statement' && guided && !creating && <BankGuidedQueue accountId={accountId} month={month} base={base} initialFocusId={initialFocusId}
        items={displayedItems} selected={selected} rows={searchRows} filter={filter} page={page} total={computedMode ? filteredSearch.totalFound : data.total}
        loading={loading} busy={busy || creating} closed={!!closed} scan={computedMode ? filteredSearch : undefined}
        groupResults={groupResults} searchingGroup={suggesting && !usingAi} aiBusy={suggesting && usingAi} message={suggestionMessage}
        onFilter={value => { changeSelection([]); setLoading(true); setFilter(value); setPage(1); }}
        onPage={value => { changeSelection([]); setLoading(true); setPage(value); }} onSelect={changeSelection}
        onReview={(items, transactions, candidate, cacheId) => { setReviewError(''); setReview({ items, transactions, candidate, cacheId }); }}
        onReject={candidate => void rejectCandidate(candidate)} onCreate={items => void beginCreate(items)}
        onIgnore={item => void mutate(`items/${item.id}/ignored`, { ignored: !item.ignoredAt }, item.ignoredAt ? 'Movimento devolvido para conferência.' : 'Movimento ignorado.')}
        onAi={item => void suggest(true, [item], false)} onRetry={item => computedMode ? filteredSearch.recheck([item.id]) : ruleSearch.retry(item.id)} onRetryScan={filteredSearch.retry}
        onBatch={() => { setBatchError(''); setBatchReview(bankBatchSnapshot(selected, searchRows)); }}
        onGroup={() => { setSearchAsGroup(true); void suggest(false, selected, true); }} onAudit={() => setTab('audit')} />}
      {tab === 'statement' && !guided && <div className={`grid items-start gap-4 ${selected.length && !closed ? 'lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]' : ''}`}>
        <Card className={`${panelClass} h-[max(42rem,calc(100dvh-23rem))]`}>
          <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">Movimentos do extrato</h2><select aria-label="Filtrar itens do extrato" value={filter} disabled={busy || loading} onChange={e => { changeSelection([]); setLoading(true); setFilter(e.target.value); setPage(1); }} className={fieldClass}><option value="ALL">Todos</option><option value="PENDING">Para conferir</option><option value="MISSING">Possíveis faltantes</option><option value="CONFIRMED">Conciliados</option><option value="IGNORED">Ignorados</option><optgroup label="Confiabilidade"><option value="HIGH">Alta</option><option value="MEDIUM_HIGH">Média alta</option><option value="MEDIUM_LOW">Média baixa</option><option value="LOW">Baixa</option></optgroup></select></div>
          {!closed && <div className="mb-3 flex shrink-0 flex-wrap items-center gap-3">
            <Button variant="outline" disabled={busy || loading || !selectedSearchesDone} onClick={() => { setBatchError(''); setBatchReview(bankBatchSnapshot(selected, searchRows)); }}>Conferir selecionados{selected.length ? ` (${selected.length})` : ''}</Button>
            {!!selected.length && !selectedSearchesDone && <span role="status" className="text-xs text-text-muted">Aguarde a conclusão das buscas dos selecionados. Se houver falha, tente a busca novamente.</span>}
          </div>}
          {loading && <p role="status" className="mb-3 text-sm text-text-muted">Carregando…</p>}
          {computedMode && <div className="mb-3 space-y-2 text-xs text-text-muted">
            <p role="status">{filteredSearch.searching ? 'Analisando o mês… ' : ''}{filteredSearch.scanned} movimento(s) analisado(s){filteredSearch.atEnd ? ' · Busca do mês concluída' : ''}.</p>
            {!!filteredSearch.incomplete && <p className="text-tone-amber">{filteredSearch.incomplete} busca(s) incompleta(s). Esses movimentos não são classificados como faltantes; a confiabilidade disponível ainda pode ser exibida.</p>}
            {filteredSearch.error && <p role="alert" className="text-tone-red">{filteredSearch.error} <button className="text-tone-blue underline" disabled={busy} onClick={filteredSearch.retry}>Tentar novamente</button></p>}
          </div>}
          {!displayedItems.length && !loading && (!computedMode || filteredSearch.atEnd) && <p className="py-10 text-center text-text-muted">{data.summary.total ? filter === 'MISSING' ? 'Nenhum possível faltante identificado nas buscas concluídas.' : 'Nenhum item neste filtro.' : 'Importe o extrato deste mês para começar.'}</p>}
          <div role="region" aria-label="Lista de movimentos do extrato" tabIndex={0} className="min-h-0 flex-1 overflow-auto overscroll-contain"><table className="w-full text-left text-sm"><thead className="sticky top-0 z-10 bg-surface"><tr className="border-b border-border text-text-muted"><th className="relative p-2"><span className="sr-only">Selecionar</span>{!closed && <input ref={selectAllRef} type="checkbox" aria-label="Marcar ou desmarcar todos os movimentos desta página" title={allPageSelected ? 'Desmarcar todos desta página' : 'Marcar todos desta página'} checked={allPageSelected} disabled={busy || loading || !eligibleItems.length} onChange={() => changeSelection(allPageSelected ? [] : eligibleItems)} />}</th><th className="p-2">Data e descrição</th><th className="p-2 text-right">Valor</th><th className="p-2">Situação</th></tr></thead>
            <tbody>{displayedItems.map(item => <tr key={item.id} className={`border-b border-border ${selected.some(s => s.id === item.id) ? 'bg-tone-blue-soft' : ''}`}>
              <td className="p-2">{!item.activeGroupId && !item.ignoredAt && !closed && <input aria-label={`Selecionar ${item.description} em ${bankDate(item.date)}`} type="checkbox" checked={selected.some(s => s.id === item.id)} disabled={busy || loading} onChange={() => toggleItem(item)} />}</td>
              <td className="max-w-md p-2"><p className="break-words">{item.description}</p><BankOpenFinanceSource item={item} /><p className="mt-1 text-xs text-text-muted">{bankDate(item.date)}</p></td><td className={`whitespace-nowrap p-2 text-right ${Number(item.amount) > 0 ? 'text-tone-emerald' : ''}`}>{bankCurrency(item.amount)}</td>
              <td className="p-2">{item.ignoredAt ? <span className="text-text-muted">Ignorado</span> : item.activeGroupId ? <button className="text-tone-emerald underline" onClick={() => setTab('audit')}>Conciliado</button> : closed ? <span className="text-tone-amber">Para conferir</span> : <BankMovementSearchStatus entry={searchRows[item.id]} disabled={busy} onRetry={() => computedMode ? filteredSearch.recheck([item.id]) : ruleSearch.retry(item.id)} />}
                {!closed && !item.activeGroupId && <button className="mt-2 block text-xs text-tone-blue underline disabled:opacity-50" disabled={busy || loading}
                  aria-label={`${item.ignoredAt ? 'Voltar a conferir' : 'Ignorar'} ${item.description} em ${bankDate(item.date)}`}
                  title={item.ignoredAt ? 'Devolve o movimento às pendências da conciliação.' : 'Retira o movimento das pendências sem criar ou alterar um lançamento financeiro.'}
                  onClick={() => void mutate(`items/${item.id}/ignored`, { ignored: !item.ignoredAt }, item.ignoredAt ? 'Movimento devolvido para conferência.' : 'Movimento ignorado.')}>{item.ignoredAt ? 'Voltar a conferir' : 'Ignorar'}</button>}
              </td>
            </tr>)}</tbody></table></div>
          {computedMode ? <div className="mt-4 flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm text-text-muted"><span>{displayedItems.length} {filter === 'MISSING' ? 'possível(is) faltante(s)' : 'correspondência(s)'} nesta página · Página {page}</span><div className="flex gap-2"><Button variant="outline" disabled={busy || loading || page <= 1} onClick={() => { changeSelection([]); setLoading(true); setPage(page - 1); }}>Anterior</Button><Button variant="outline" disabled={busy || loading || !filteredSearch.done || (filteredSearch.atEnd && page * 50 >= filteredSearch.totalFound)} onClick={() => { changeSelection([]); setLoading(true); setPage(page + 1); }}>Próxima</Button></div></div>
            : <Pagination page={page} total={data.total} size={50} disabled={busy || loading} onChange={value => { changeSelection([]); setPage(value); }} />}
        </Card>
        {!!selected.length && !closed && <Card className={`${panelClass} h-[max(42rem,calc(100dvh-23rem))] [&>div]:overflow-y-auto [&>div]:overscroll-contain`}>
          <div className="mb-2 flex shrink-0 items-center gap-2">
            <h2 className="font-semibold">Sugestões de correspondência</h2>
            <InfoModalButton modalTitle="Sobre as sugestões de correspondência" buttonLabel="Ajuda sobre as sugestões de correspondência">
              <p>{searchAsGroup ? 'A busca considera a soma dos movimentos selecionados, usando apenas as regras.' : 'As regras buscam automaticamente cada movimento. Selecionar um item apenas mostra as sugestões disponíveis.'}</p>
              {selected.some(item => item.openFinance) ? <p>Para movimentos do Open Finance, use o histórico do Cash ou a busca manual. A consulta à IA fica desativada.</p>
                : <p>Se as sugestões não forem adequadas, selecione um único movimento e clique em “Sugerir com IA”. A IA só é consultada após esse clique e avalia os candidatos encontrados, independentemente da confiabilidade. Sem candidatos, use a busca manual.</p>}
              <p>A confiabilidade indica a força dos critérios, não uma garantia de acerto.</p>
            </InfoModalButton>
          </div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm"><span>{selected.length} selecionado(s) · {bankCurrency(selectedTotal)}</span><Button variant="outline" disabled={busy} onClick={() => changeSelection([])}>Desmarcar todos</Button></div>
          {selected.length > 1 && <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={searchAsGroup} disabled={busy || suggesting || !groupAllowed} onChange={e => { setSearchAsGroup(e.target.checked); setGroupResults([]); setSuggestionMessage(''); }} />Buscar pela soma dos selecionados (agrupar)</label>}
          {!groupAllowed && <p className="mb-3 text-sm text-text-muted">Para vincular manualmente ou criar um único lançamento, selecione até 20 movimentos de entrada ou até 20 de saída.</p>}
          <div className="mb-4 flex flex-wrap gap-2">
            <Button disabled={busy || suggesting || (searchAsGroup && !groupAllowed)} onClick={() => void suggest()}>{suggesting && !usingAi ? `Buscando… ${searchProgress}/${selected.length}` : 'Buscar correspondências'}</Button>
            {selected.length === 1 && !selected[0].openFinance && <Button variant="outline" disabled={busy || suggesting || !canRequestAi} onClick={() => void suggest(true)}>{suggesting && usingAi ? 'Consultando IA…' : 'Sugerir com IA'}</Button>}
          </div>
          {!searchAsGroup && selected.some(item => !searchRows[item.id] || ['queued', 'searching'].includes(searchRows[item.id].status)) && <p role="status" className="mb-3 text-sm text-tone-blue">Buscando movimentos selecionados… Você já pode conferir as sugestões disponíveis.</p>}
          {!results.length && groupAllowed && <div className="mb-3 flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => setTab('transactions')}>Buscar lançamento manualmente</Button><Button variant="outline" disabled={busy} onClick={() => void beginCreate()}>Registrar lançamento faltante</Button></div>}
          {suggestionMessage && <p role="status" className="mb-3 text-sm text-text-muted">{suggestionMessage}</p>}
          <BankMatchSuggestions results={results} items={selected} disabled={busy}
            onManual={item => { changeSelection([item]); setTab('transactions'); }}
            onCreate={item => void beginCreate([item])}
            onReview={(candidate, cacheId) => { setReviewError(''); setReview({ items: candidate.items, transactions: candidate.transactions, candidate, cacheId }); }}
            onReject={candidate => void rejectCandidate(candidate)} />
        </Card>}
      </div>}
      {tab === 'transactions' && <Card headerTitle="Lançamentos sem vínculo" headerSubtitle="Confira também o que está lançado no sistema e ainda não corresponde a um item do extrato. Pendências financeiras aparecem identificadas.">
        <form className="mb-4 flex flex-wrap gap-3" onSubmit={e => { e.preventDefault(); setSearch(searchDraft); setTransactionPage(1); }}>
          <input aria-label="Buscar lançamento pela descrição" placeholder="Buscar pela descrição" value={searchDraft} onChange={e => setSearchDraft(e.target.value)} className={`${fieldClass} min-w-48 flex-1`} />
          <select aria-label="Período da busca manual" value={days} onChange={e => { setDays(Number(e.target.value)); setTransactionPage(1); setManual([]); }} className={fieldClass}><option value={0}>Mês selecionado</option><option value={7}>Mês + 7 dias nas bordas</option><option value={31}>Mês + 31 dias nas bordas</option><option value={366}>Mês + 1 ano nas bordas</option></select><Button type="submit" disabled={busy}>Buscar</Button>
        </form>
        {!selected.length && <p className="mb-3 text-sm text-text-muted">Selecione primeiro os itens na aba Extrato para vincular lançamentos.</p>}
        {loading && <p role="status">Carregando…</p>}
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-border text-text-muted"><th className="relative p-2"><span className="sr-only">Selecionar</span></th><th className="p-2">Lançamento</th><th className="p-2">Data</th><th className="p-2">Valor</th><th className="p-2">Situação</th></tr></thead><tbody>
          {transactions.items.map(t => <tr key={t.id} className="border-b border-border"><td className="p-2"><input type="checkbox" aria-label={`Selecionar lançamento ${t.description}`} disabled={busy || closed || !groupAllowed} checked={manual.some(m => m.id === t.id)} onChange={() => setManual(current => current.some(m => m.id === t.id) ? current.filter(m => m.id !== t.id) : current.length < 20 ? [...current, t] : current)} /></td>
            <td className="p-2"><Link href={{ pathname: `/financial/transactions/${t.id}`, query: { returnTo: `/financial/accounts/${accountId}/${guided ? 'reconciliation-v2' : 'reconciliation'}?month=${month}` } }} className="text-tone-blue hover:underline">{t.description}</Link>{t.type === 'TRANSFER' && <p className="text-xs text-text-muted">Transferência</p>}</td>
            <td className="whitespace-nowrap p-2">{bankDate(t.status === 'COMPLETED' ? t.effectiveDate || t.date : t.dueDate || t.date)}</td><td className="whitespace-nowrap p-2">{bankCurrency(t.amount)}</td><td className="p-2">{t.status === 'COMPLETED' ? 'Liquidado' : 'Pendente'}</td></tr>)}
        </tbody></table></div>
        {!transactions.items.length && !loading && <p className="py-6 text-center text-text-muted">Nenhum lançamento sem vínculo nesta busca.</p>}
        {!!manual.length && <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><span>{manual.length} lançamento(s) selecionado(s) · {bankCurrency(bankTotal(manual))}</span><Button variant="outline" disabled={busy} onClick={() => setManual([])}>Desmarcar lançamentos</Button><Button disabled={busy || !groupAllowed || closed} onClick={() => { setReviewError(''); setReview({ items: selected, transactions: manual.map(t => ({ ...t, date: t.status === 'COMPLETED' ? t.effectiveDate || t.date : t.dueDate || t.date })) }); }}>Revisar seleção manual</Button></div>}
        <Pagination page={transactionPage} total={transactions.total} size={50} disabled={busy || loading} onChange={setTransactionPage} />
      </Card>}
      {tab === 'audit' && <div className="space-y-4">
        <Card headerTitle="Meses e extratos importados">
          <div className="mb-4 flex flex-wrap gap-2">{data.history.map(h => <button key={h.id} disabled={busy} className={`${fieldClass} ${h.month === month ? 'border-blue-500' : ''}`} onClick={() => onMonthChange(h.month)}>{h.month.split('-').reverse().join('/')} · {h.status === 'COMPLETED' ? 'Concluído' : 'Em andamento'}</button>)}</div>
          {data.imports.map(file => <div key={file.id} className="border-t border-border py-3 text-sm"><p>{file.fileName} · {file.bank} · {bankTimestamp(file.createdAt)}</p>
            {file.metadata.closingBalance !== null && <p className="mt-1 text-text-muted">Saldo de referência do extrato · {bankCurrency(file.metadata.closingBalance)}{file.metadata.balanceDate ? ` em ${bankDate(file.metadata.balanceDate)}` : ''}.</p>}
          </div>)}
          <p className="mt-3 text-xs text-text-muted">Os saldos do extrato são referências históricas. A conciliação verifica os vínculos dos movimentos do mês.</p>
        </Card>
        <Card headerTitle="Histórico de correspondências" headerSubtitle="Desfazer libera o vínculo para nova revisão e mantém o lançamento financeiro.">
          {audit?.groups.map(group => <div key={group.id} className="mb-3 rounded border border-border p-4">
            <div className="flex flex-wrap justify-between gap-2"><p className={`font-semibold ${group.status === 'CONFIRMED' ? 'text-tone-emerald' : 'text-tone-amber'}`}>Vínculo #{group.id} · {group.status === 'CONFIRMED' ? 'Confirmado' : group.status === 'REVIEW' ? 'Revisão necessária' : 'Desfeito'}</p><span className="text-xs text-text-muted">{bankTimestamp(group.createdAt)} · Usuário #{group.createdBy}</span></div>
            <div className="my-3 grid gap-3 text-sm md:grid-cols-2"><div><p className="mb-1 text-text-muted">Extrato</p>{group.items.map(({ item }) => <p key={item.id}>{item.description} · {bankCurrency(item.amount)}</p>)}</div><div><p className="mb-1 text-text-muted">Lançamentos na confirmação</p>{group.transactions.map(t => <p key={t.id}>{t.restricted ? 'Lançamento com acesso restrito.' : `${t.snapshot?.description || 'Lançamento removido'} · ${bankCurrency(t.snapshot?.amount || 0)}`}</p>)}</div></div>
            {group.note && <p className="mb-2 text-sm text-text-muted">{group.note}</p>}
            {group.status !== 'UNDONE' && !closed && <Button variant="outline" disabled={busy} onClick={() => { setUndoId(group.id); setUndoNote(''); }}>Desfazer vínculo</Button>}
            {undoId === group.id && <form className="mt-3 flex flex-wrap gap-3" onSubmit={async e => { e.preventDefault(); if (await mutate('undo', { groupId: group.id, note: undoNote }, 'Vínculo desfeito. O lançamento foi mantido.')) setUndoId(null); }}><input aria-label="Motivo para desfazer" placeholder="Motivo para desfazer" required maxLength={500} value={undoNote} onChange={e => setUndoNote(e.target.value)} className={`${fieldClass} flex-1`} /><Button disabled={busy} type="submit">Confirmar desfazer</Button><Button disabled={busy} variant="outline" type="button" onClick={() => setUndoId(null)}>Cancelar</Button></form>}
          </div>)}
          {audit && <Pagination page={auditPage} total={audit.total} size={20} disabled={busy} onChange={setAuditPage} />}
          <details className="mt-5 text-sm"><summary className="cursor-pointer">Atividades recentes do mês</summary>{audit?.events.map(event => <p key={event.id} className="mt-2 text-text-muted">{bankTimestamp(event.createdAt)} · {eventLabels[event.action] || event.action}{['IGNORE_ITEM', 'RESTORE_ITEM'].includes(event.action) && event.details?.description ? ` · ${event.details.description}` : ''}{event.userId ? ` · Usuário #${event.userId}` : ''}</p>)}</details>
        </Card>
      </div>}
    </>}
    {!data && loading && <p role="status" className="py-16 text-center">Carregando conciliação…</p>}
    {review && <BankMatchReview items={review.items} transactions={review.transactions} historyReason={review.candidate?.historyReason} busy={busy} error={reviewError} onClose={() => { if (!busy) setReview(null); }} onConfirm={(settle, date, note) => void confirmReview(settle, date, note)} />}
    {batchReview && <BankBatchReview snapshot={batchReview} busy={busy} error={batchError} onClose={() => { if (!busy) setBatchReview(null); }} onConfirm={() => void confirmBatch()} />}
    {resetOpen && <ConfirmationModal isOpen title="Reiniciar conciliação deste mês?" message={`Serão apagados os vínculos, o histórico e os movimentos importados de ${month.split('-').reverse().join('/')} da conta ${data?.account.name}. Os arquivos sem uso em outros meses também serão removidos. Os lançamentos financeiros serão mantidos. Esta limpeza não pode ser desfeita; você poderá importar outro extrato.`}
      confirmText="Apagar e reiniciar" loading={busy} onClose={() => { if (!busy) setResetOpen(false); }} onConfirm={async () => {
        if (await mutate('reset', { confirmed: true }, 'Conciliação reiniciada. Selecione o extrato para começar novamente.')) { setResetOpen(false); setUpload(null); setPage(1); setFilter(guided ? 'PENDING' : 'ALL'); setTab('statement'); }
      }} />}
  </div>;
}
