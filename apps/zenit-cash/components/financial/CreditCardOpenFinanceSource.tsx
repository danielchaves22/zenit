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
    date: string;
    description: string;
    amount: string;
    status: 'PENDING' | 'POSTED';
  }>;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function CreditCardOpenFinanceSource({
  accountId, link, available, loadError, retry, disabled, data, billKey, onLoad, onSelect, canUse,
  loading, setLoading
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
      const { data: result } = await api.get<OpenFinanceBills>(
        `${openFinanceAccountPath(accountId)}/bills`, { signal: controller.signal }
      );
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
            Últimos 60 dias. Estes lançamentos ficam disponíveis só para consulta até o banco informar a fatura.
          </p>
          <ul aria-label="Lançamentos sem fatura" className="max-h-56 divide-y divide-border overflow-y-auto">
            {unassigned.map((entry, index) => (
              <li key={index} className="flex items-start justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="break-words text-text">{entry.description}</div>
                  <div className="text-xs text-text-muted">
                    {formatCalendarDate(entry.date)} · {entry.status === 'POSTED' ? 'Efetivado' : 'Pendente'}
                  </div>
                </div>
                <span className="shrink-0 text-text">{currency.format(Number(entry.amount))}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
