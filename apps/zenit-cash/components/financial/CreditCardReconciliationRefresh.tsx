import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/ToastContext';
import api from '@/lib/api';
import type { CreditCardReconciliationSourceType } from '@/utils/banks';
import { readFileAsDataUrl } from '@/utils/creditCardReconciliation';
import { formatCalendarDate } from '@/utils/financialStatus';
import { getOpenFinanceBills, UnassignedMovements, type OpenFinanceBill, type OpenFinanceBills } from './CreditCardOpenFinanceSource';

interface StatementRow {
  id: string;
  description: string;
  amount: string;
  date: string | null;
  direction: 'DEBIT' | 'CREDIT';
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  cardSuffix?: string | null;
  resolution?: string;
}

interface RefreshPreview {
  previewToken: string;
  unchanged: boolean;
  previousTotal: string;
  total: string;
  unavailable?: Pick<StatementRow, 'id' | 'description' | 'amount' | 'date'>[];
  summary: {
    preservedCount: number;
    unchangedCount: number;
    addedCount: number;
    changedCount: number;
    removedCount: number;
    ambiguousCount: number;
  };
  changes: {
    kind: 'ADDED' | 'CHANGED' | 'REMOVED' | 'AMBIGUOUS';
    reason?: 'LINK_CHANGED';
    before?: StatementRow;
    after?: StatementRow;
  }[];
}

interface RefreshProps<Workspace> {
  session: {
    id: number;
    accountId: number;
    revision: number;
    sourceType: CreditCardReconciliationSourceType | 'OPEN_FINANCE';
  };
  dueDate: string;
  provisional?: {
    currentIds: Set<string>;
    matchesBill: (bill: OpenFinanceBill) => boolean;
  };
  disabled: boolean;
  active: boolean;
  hasDrafts: boolean;
  onActiveChange: (active: boolean) => void;
  onConflict: () => void;
  onApply: (workspace: Workspace) => void;
}

const formats = {
  CAIXA_PDF: { accept: '.pdf,.txt', label: 'PDF ou TXT da Caixa' },
  BRADESCO_CSV: { accept: '.csv', label: 'CSV do Bradesco' },
  NUBANK_CSV: { accept: '.csv', label: 'CSV do Nubank' },
  NUBANK_OFX: { accept: '.ofx', label: 'OFX do Nubank' }
};
const labels = { ADDED: 'Novo', CHANGED: 'Alterado', REMOVED: 'Ausente', AMBIGUOUS: 'Ambíguo' };
const decisions: Record<string, string> = {
  CONFIRMED_EXISTING: 'Vínculo confirmado',
  IMPORTED: 'Já importado',
  LINKED_FIXED: 'Fixa vinculada',
  IGNORED: 'Ignorado'
};
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function Row({ row, label }: { row: StatementRow; label?: string }) {
  return (
    <div className="break-words">
      {label && <span className="font-medium">{label} · </span>}
      {row.description} · {row.direction === 'CREDIT' && 'Crédito '}
      {currency.format(Number(row.amount))}
      {row.date && ` · ${formatCalendarDate(row.date)}`}
      {row.installmentNumber && row.totalInstallments && row.totalInstallments > 1
        ? ` · parcela ${row.installmentNumber}/${row.totalInstallments}` : ''}
      {row.cardSuffix && ` · final ${row.cardSuffix}`}
      {row.resolution && decisions[row.resolution] && ` · ${decisions[row.resolution]}`}
    </div>
  );
}

function Changes({ preview, hasDrafts, partial }: { preview: RefreshPreview; hasDrafts: boolean; partial: boolean }) {
  const { summary, changes } = preview;
  return (
    <>
      <p className="font-medium text-text">
        {partial ? 'Total parcial' : 'Total'} de {currency.format(Number(preview.previousTotal))} para {currency.format(Number(preview.total))}
      </p>
      <p>
        Itens sem alteração · {summary.unchangedCount}<br />
        Decisões preservadas · {summary.preservedCount}
      </p>
      <dl className="grid grid-cols-2 gap-2">
        {Object.entries({
          Novos: summary.addedCount, Alterados: summary.changedCount,
          Ausentes: summary.removedCount, Ambíguos: summary.ambiguousCount
        }).map(([label, count]) => (
          <div key={label} className="flex flex-wrap justify-between gap-1 rounded-lg bg-elevated p-2">
            <dt>{label}</dt><dd className="font-semibold text-text">{count}</dd>
          </div>
        ))}
      </dl>
      <p>A atualização não cria, altera ou exclui lançamentos financeiros. Você decide o que importar.</p>
      {Boolean(summary.changedCount || summary.removedCount || summary.ambiguousCount) && (
        <p className="text-tone-amber">
          As decisões dos itens alterados, ambíguos e ausentes serão removidas da conciliação.
          Confira as compras já lançadas para evitar duplicações.
        </p>
      )}
      {Boolean(preview.unavailable?.length) && (
        <div className="space-y-1 text-tone-amber">
          <p>O banco deixou de listar estes itens entre as compras sem fatura. Eles continuam no total parcial até a conferência da fatura definitiva.</p>
          <ul className="list-disc pl-4">
            {preview.unavailable?.map(row => (
              <li key={row.id}>{row.description} · {currency.format(Number(row.amount))}{row.date && ` · ${formatCalendarDate(row.date)}`}</li>
            ))}
          </ul>
        </div>
      )}
      {hasDrafts && <p className="text-tone-amber">As seleções e edições ainda não salvas serão descartadas.</p>}
      {changes.length > 0 && (
        <ul className="divide-y divide-border" aria-label="Diferenças na fatura">
          {changes.map(({ kind, before, after, reason }, index) => (
            <li key={index} className="space-y-1 py-2">
              <span className="font-medium text-text">
                {reason === 'LINK_CHANGED' ? 'Revisar vínculo no Cash' : labels[kind]}
              </span>
              {before && <Row row={before} label={after && !reason ? 'Antes' : undefined} />}
              {after && reason !== 'LINK_CHANGED' && (
                <Row row={after} label={before ? 'Agora' : undefined} />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function CreditCardReconciliationRefresh<Workspace>({
  session, dueDate, provisional, disabled, active, hasDrafts, onActiveChange, onConflict, onApply
}: RefreshProps<Workspace>) {
  const { addToast } = useToast();
  const { id, accountId, revision, sourceType } = session;
  const format = sourceType === 'OPEN_FINANCE' ? null : formats[sourceType];
  const url = `/financial/credit-cards/${accountId}/reconciliation/sessions/${id}/refresh`;
  const [phase, setPhase] = useState<'LOAD' | 'COMPARE' | 'APPLY' | null>(null);
  const [preview, setPreview] = useState<RefreshPreview | null>(null);
  const [bank, setBank] = useState<OpenFinanceBills | null>(null);
  const [billKey, setBillKey] = useState('');
  const [provisionalItemKeys, setProvisionalItemKeys] = useState<string[]>([]);
  const eligibleBills = provisional && bank ? bank.bills.filter(provisional.matchesBill) : [];
  const extra = provisional && bank
    ? bank.unassigned?.filter(entry => !provisional.currentIds.has(entry.key)) ?? [] : [];
  const definitive = eligibleBills.find(bill => bill.key === billKey);
  const [error, setError] = useState('');
  const file = useRef<{ fileName: string; fileBase64: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = body.current?.closest('[role="dialog"]');
    body.current?.focus();
    const trapTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const controls = dialog?.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, [tabindex="0"]');
      if (!controls?.length) return;
      const start = controls[0];
      const end = controls[controls.length - 1];
      if (document.activeElement === (event.shiftKey ? start : end)) {
        event.preventDefault();
        (event.shiftKey ? end : start).focus();
      }
    };
    document.addEventListener('keydown', trapTab);
    return () => {
      document.removeEventListener('keydown', trapTab);
      previous?.focus();
    };
  }, [active]);

  function close() {
    request.current?.abort();
    request.current = null;
    file.current = null;
    setBank(null);
    setBillKey('');
    setProvisionalItemKeys([]);
    setPreview(null);
    setPhase(null);
    setError('');
    onActiveChange(false);
  }

  async function loadProvisional() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setPhase('LOAD');
    setBank(null);
    setBillKey('');
    setProvisionalItemKeys([]);
    try {
      const result = await getOpenFinanceBills(accountId, controller.signal);
      if (!controller.signal.aborted) setBank(result);
    } catch (err: any) {
      if (!controller.signal.aborted) setError(err.response?.data?.error || 'Não foi possível consultar as faturas. Tente novamente.');
    } finally {
      if (!controller.signal.aborted) {
        setPhase(null);
        request.current = null;
      }
    }
  }

  async function compareOrApply(nextFile?: File) {
    if (request.current || preview?.unchanged) return;
    if (nextFile && format && !format.accept.split(',').some(ext => nextFile.name.toLowerCase().endsWith(ext))) {
      setError(`Selecione um arquivo no formato ${format.label}.`);
      return;
    }
    if (nextFile && (!nextFile.size || nextFile.size > 7_500_000)) {
      setError(nextFile.size ? 'O arquivo da fatura excede o tamanho suportado.' : 'O arquivo da fatura está vazio.');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError('');
    setPhase(preview ? 'APPLY' : 'COMPARE');
    try {
      if (nextFile) {
        const fileBase64 = await readFileAsDataUrl(nextFile);
        if (signal.aborted) return;
        file.current = { fileName: nextFile.name, fileBase64 };
      }
      const payload = {
        sourceType, expectedRevision: revision, ...file.current,
        ...(provisional ? (billKey ? { billKey } : { provisionalItemKeys }) : {})
      };
      if (preview) {
        const result = await api.post<Workspace>(url, { ...payload, previewToken: preview.previewToken }, { signal });
        if (signal.aborted) return;
        close();
        onApply(result.data);
      } else {
        const { data } = await api.post<RefreshPreview>(url, payload, { signal });
        if (signal.aborted) return;
        if (!data.unchanged && !data.previewToken) throw new Error('Não foi possível validar a prévia.');
        setPreview(data);
      }
    } catch (err: any) {
      if (signal.aborted) return;
      const message = err.response?.data?.error || 'Não foi possível atualizar a fatura. Faça uma nova consulta.';
      if (['REVISION_CONFLICT', 'SESSION_COMPLETED', 'RECONCILIATION_SESSION_NOT_FOUND'].includes(err.response?.data?.code)) {
        close();
        addToast(message, 'error');
        onConflict();
        return;
      }
      setError(message);
      file.current = null;
      setPreview(null);
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setPhase(null);
        if (body.current) body.current.scrollTop = 0;
        body.current?.focus();
      }
    }
  }

  return (
    <>
      <Button type="button" variant="outline" disabled={disabled}
        onClick={() => {
          onActiveChange(true);
          if (provisional) void loadProvisional();
          else if (!format) void compareOrApply();
        }}>
        <RefreshCw size={15} /> Atualizar fatura
      </Button>
      {active && createPortal(
        <Modal isOpen title="Atualizar fatura" onClose={close} loading={phase === 'APPLY'}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={phase === 'APPLY'} onClick={close}>
                {preview?.unchanged ? 'Voltar à conciliação' : 'Cancelar'}
              </Button>
              {provisional && bank && !phase && !preview && !error && (
                <Button type="button" onClick={() => void compareOrApply()}>Comparar</Button>
              )}
              {preview && !preview.unchanged && (
                <Button type="button" disabled={Boolean(phase)} onClick={() => void compareOrApply()}>
                  {phase === 'APPLY' ? 'Atualizando…' : definitive ? 'Usar fatura definitiva' : 'Confirmar atualização'}
                </Button>
              )}
              {!format && error && (
                <Button type="button" disabled={Boolean(phase)}
                  onClick={() => void (provisional ? loadProvisional() : compareOrApply())}>Consultar novamente</Button>
              )}
            </div>
          }>
          <div ref={body} tabIndex={0} className="max-h-[max(5rem,calc(100dvh-15rem))] space-y-3 overflow-y-auto break-words pr-1 text-sm text-text-muted focus-visible:outline-accent">
            <p>{file.current?.fileName || format?.label || 'Open Finance'} · Vencimento em {formatCalendarDate(definitive?.dueDate ?? dueDate)}</p>
            {error && <p role="alert" className="text-tone-red">{error}</p>}
            {phase === 'LOAD' && <p role="status">Consultando lançamentos e faturas…</p>}
            {provisional && bank && !preview && !phase && !error && (
              <>
                {eligibleBills.length > 0 ? (
                  <>
                    <p className="font-medium text-accent">Fatura definitiva disponível</p>
                    <label className="block font-medium text-text">
                      Origem da atualização
                      <select className="mt-1 block w-full min-w-0 rounded border border-border bg-background px-2 py-2 text-sm"
                        value={billKey} onChange={event => setBillKey(event.target.value)}>
                        <option value="">Continuar provisória</option>
                        {eligibleBills.map(bill => (
                          <option key={bill.key} value={bill.key}>
                            Definitiva · {formatCalendarDate(bill.dueDate)} · {currency.format(Number(bill.totalAmount))}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : (
                  <p>O banco ainda não informou a fatura definitiva para este vencimento.</p>
                )}
                {definitive ? (
                  <p>Compare a fatura completa do banco com a provisória. Confira as diferenças antes de confirmar a mudança.</p>
                ) : (
                  <>
                    <p>As compras da provisória serão consultadas de novo. Marque apenas as que deseja acrescentar a esta fatura.</p>
                    {extra.length ? (
                      <div className="rounded-lg border border-border">
                        <UnassignedMovements entries={extra} selected={provisionalItemKeys} onChange={setProvisionalItemKeys} />
                      </div>
                    ) : <p>Nenhuma compra nova sem fatura identificada.</p>}
                  </>
                )}
              </>
            )}
            {phase === 'COMPARE' && <p role="status">Comparando com a fatura salva…</p>}
            {format && !preview && !phase && (
              <label className="block">
                Selecione o arquivo atualizado desta fatura
                <input type="file" accept={format.accept}
                  className="mt-2 block w-full text-sm file:mr-2 file:rounded-lg file:border file:border-border file:bg-elevated file:px-2 file:py-2 file:text-text"
                  onChange={event => {
                    const selected = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (selected) void compareOrApply(selected);
                  }} />
              </label>
            )}
            {preview?.unchanged && <p role="status">A fatura já está atualizada. Nenhuma alteração foi feita.</p>}
            {preview && !preview.unchanged && (
              <>
                {definitive && <p className="font-semibold text-accent">Da provisória para a fatura definitiva</p>}
                {provisional && preview.summary.ambiguousCount > 0 && (
                  <p className="text-tone-amber">Uma compra repetida ou com outro identificador exige nova confirmação.</p>
                )}
                <Changes preview={preview} hasDrafts={hasDrafts} partial={Boolean(provisional && !definitive)} />
              </>
            )}
          </div>
        </Modal>,
        document.body
      )}
    </>
  );
}
