import { Landmark, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import api from '@/lib/api';
import { getErrorMessage } from '@/lib/http-error';
import { openFinanceAccountPath, type OpenFinanceLink } from '@/lib/open-finance';
import { formatCalendarDate } from '@/utils/financialStatus';

export interface OpenFinanceBill {
  key: string;
  dueDate: string;
  totalAmount: string;
}

export interface OpenFinanceBills {
  bankName: string;
  maskedNumber: string | null;
  bills: OpenFinanceBill[];
  unassigned?: Array<{
    key: string;
    assignedReference?: string;
    date: string;
    description: string;
    amount: string;
    status: 'PENDING' | 'POSTED';
  }>;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function canSelectMovement(entry: NonNullable<OpenFinanceBills['unassigned']>[number]) {
  return Boolean(entry.key) && !entry.assignedReference;
}

export async function getOpenFinanceBills(accountId: number, signal: AbortSignal) {
  const { data } = await api.get<OpenFinanceBills>(`${openFinanceAccountPath(accountId)}/bills`, { signal });
  return data;
}

export function UnassignedMovements({
  entries, selected, onChange, disabled
}: {
  entries: NonNullable<OpenFinanceBills['unassigned']>;
  selected: string[];
  onChange: (keys: string[]) => void;
  disabled?: boolean;
}) {
  const chosen = new Set(selected);
  const selectableKeys = entries.filter(canSelectMovement).map(entry => entry.key);
  const allSelected = selectableKeys.length > 0 && selectableKeys.every(key => chosen.has(key));
  const subtotal = entries.reduce((sum, entry) => (
    chosen.has(entry.key) ? sum + Math.round(Number(entry.amount) * 100) : sum
  ), 0);
  return (
    <div role="group" aria-label="Compras sem fatura identificada">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !selectableKeys.length}
          onClick={() => onChange(allSelected ? [] : selectableKeys)}
        >
          {allSelected ? 'Desmarcar tudo' : 'Marcar tudo'}
        </Button>
        <span role="status" className="text-xs font-medium text-text">
          {selected.length === 1 ? '1 selecionado' : `${selected.length} selecionados`} · {currency.format(subtotal / 100)}
        </span>
      </div>
      <ul aria-label="Lançamentos sem fatura" className="max-h-64 divide-y divide-border overflow-y-auto">
        {entries.map((entry, index) => (
          <li key={entry.key || index}>
            <label className={`flex items-start gap-2 px-3 py-2 ${chosen.has(entry.key) ? 'bg-accent/10' : ''} ${disabled || !canSelectMovement(entry) ? 'cursor-default' : 'cursor-pointer hover:bg-elevated'}`}>
              <input
                type="checkbox"
                className="mt-1 shrink-0 rounded border-border-strong text-accent focus:ring-accent"
                checked={chosen.has(entry.key)}
                disabled={disabled || !canSelectMovement(entry)}
                onChange={event => onChange(event.target.checked
                  ? [...selected, entry.key] : selected.filter(key => key !== entry.key))}
              />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 text-text">
                <span className="min-w-0 flex-1 basis-32 break-words">
                  <span>{entry.description}</span>
                  <span className="block text-xs text-text-muted">
                    {formatCalendarDate(entry.date)} · {entry.status === 'POSTED' ? 'Efetivado' : 'Pendente'}
                  </span>
                  {entry.assignedReference && (
                    <span className="block text-xs text-tone-amber">Em conciliação de {entry.assignedReference}</span>
                  )}
                </span>
                <span className="font-medium">{currency.format(Number(entry.amount))}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CreditCardOpenFinanceSource({
  accountId, link, available, loadError, retry, disabled, data, billKey, onLoad, onSelect, canUse,
  loading, setLoading, provisionalItemKeys, onSelectProvisional
}: {
  accountId: number;
  link?: OpenFinanceLink;
  available: boolean;
  loadError: boolean;
  retry: () => void;
  disabled: boolean;
  loading: boolean;
  setLoading: (value: boolean) => void;
  data: OpenFinanceBills | null;
  billKey: string;
  provisionalItemKeys: string[];
  onSelectProvisional: (keys: string[]) => void;
  onLoad: (data: OpenFinanceBills) => void;
  onSelect: (bill: OpenFinanceBill | undefined) => void;
  canUse: (bill: OpenFinanceBill) => boolean;
}) {
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    setLoading(false);
  }, [setLoading]);

  async function load() {
    if (!link?.active || loading || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const result = await getOpenFinanceBills(accountId, controller.signal);
      if (!controller.signal.aborted) onLoad(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(getErrorMessage(err, 'Não foi possível consultar as faturas. Tente novamente.'));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  if (loadError) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-text-muted">
        Não foi possível verificar o vínculo com o Open Finance.
        <Button type="button" variant="outline" onClick={retry}>Tentar novamente</Button>
      </div>
    );
  }
  if (!available) return null;
  if (!link?.active) {
    return (
      <div className="mt-3 text-sm text-text-muted">
        {link ? 'O vínculo com o Open Finance precisa ser revisado.' : 'Para consultar as faturas pelo Open Finance, vincule este cartão.'}{' '}
        <Link className="font-medium text-accent underline" href={`/financial/credit-cards/${accountId}`}>
          {link ? 'Revisar vínculo' : 'Vincular cartão'}
        </Link>
      </div>
    );
  }

  const unassigned = data?.unassigned ?? [];
  return (
    <div className="mt-3 min-w-0 space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant={data ? 'outline' : 'accent'} onClick={load}
          disabled={disabled || loading} aria-busy={loading}>
          {loading || data ? <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> : <Landmark size={16} />}
          {loading ? 'Consultando faturas…' : data ? 'Atualizar faturas' : 'Consultar Open Finance'}
        </Button>
        <span className="break-words text-text-muted">
          {data?.bankName || link.bankName} {data?.maskedNumber || link.maskedNumber}
        </span>
      </div>
      {error && <p role="alert" className="text-tone-red">{error}</p>}
      {data && (data.bills.length ? (
        <label className="block text-xs font-medium text-text-muted">
          Fatura no Open Finance
          <select className="mt-1 block w-full min-w-0 rounded border border-border bg-background px-3 py-2 text-sm text-text focus:border-accent focus:ring disabled:opacity-60"
            value={billKey} disabled={disabled || loading}
            onChange={(event) => onSelect(data.bills.find((entry) => entry.key === event.target.value))}>
            <option value="">Escolha pelo vencimento</option>
            {data.bills.map((entry) => (
              <option key={entry.key} value={entry.key} disabled={!canUse(entry)}>
                {formatCalendarDate(entry.dueDate)} · {currency.format(Number(entry.totalAmount))}
                {!canUse(entry) && ' · indisponível no Cash'}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p role="status" className="text-text-muted">O banco ainda não informou faturas para este cartão.</p>
      ))}
      {data && data.bills.some((entry) => !canUse(entry)) && (
        <p className="text-xs text-text-muted">
          Faturas já pagas ou sem referência compatível no Cash não podem ser conciliadas.
        </p>
      )}
      {unassigned.length > 0 && (
        <details className="rounded-lg border border-border bg-surface">
          <summary className="cursor-pointer px-3 py-2 font-medium text-text">
            Sem fatura identificada ({unassigned.length})
          </summary>
          <p className="px-3 pb-2 text-xs text-text-muted">
            Para iniciar uma conciliação provisória, marque as compras e confira a fatura no Cash.
            Os últimos 60 dias podem incluir mais de uma fatura.
          </p>
          <UnassignedMovements entries={unassigned} selected={provisionalItemKeys}
            onChange={onSelectProvisional} disabled={disabled || loading} />
        </details>
      )}
    </div>
  );
}
