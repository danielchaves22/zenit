import React, { useEffect, useRef, useState } from 'react';
import { Landmark, X } from 'lucide-react';
import type { AxiosError } from 'axios';
import api from '@/lib/api';
import { openFinanceAccountPath } from '@/lib/open-finance';
import { BankOpenFinancePreview, BankWorkspace, bankCurrency, bankDate } from '@/lib/bank-reconciliation';
import { Button } from '@/components/ui/Button';

interface Props {
  account: BankWorkspace['account'];
  link: NonNullable<BankWorkspace['openFinance']>;
  month: string;
  closed: boolean;
  disabled: boolean;
  onImported: (result: { created: number; reused: number }) => void;
}

const movementLabel = { NEW: 'Novo', EXISTING: 'Já importado', REVIEW: 'Conferir antes de incluir' };
const pageSize = 50;

function requestError(error: unknown, fallback: string) {
  const message = (error as AxiosError<{ error?: string }>)?.response?.data?.error;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

export default function BankOpenFinanceImport({ account, link, month, closed, disabled, onImported }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController>();
  const [preview, setPreview] = useState<BankOpenFinancePreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reviewOnly, setReviewOnly] = useState(false);
  const [page, setPage] = useState(1);
  const base = openFinanceAccountPath(account.id);
  const rows = preview?.movements || [];
  const review = rows.filter(row => row.status === 'REVIEW');
  const newIds = rows.filter(row => row.status === 'NEW').map(row => row.id);
  const hasAllNew = newIds.every(id => selected.has(id));
  const filtered = reviewOnly ? review : rows;
  const pageCount = Math.ceil(filtered.length / pageSize);

  useEffect(() => () => request.current?.abort(), []);

  function showPage(next: number) {
    setPage(next);
    if (dialog.current?.open) scrollArea.current?.focus();
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }

  function close() {
    request.current?.abort();
    dialog.current?.close();
    setPreview(null);
    setSelected(new Set());
    setError('');
    setReviewOnly(false);
  }

  async function loadPreview() {
    if (!account.isActive || disabled || saving) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setPreview(null);
    setReviewOnly(false);
    setSelected(new Set());
    showPage(1);
    if (!dialog.current?.open) dialog.current?.showModal();
    try {
      const { data } = await api.post<BankOpenFinancePreview>(`${base}/preview`, { month },
        { signal: controller.signal, timeout: 60000 });
      if (controller.signal.aborted) return;
      if (data.month !== month) {
        setError('O período retornado não corresponde ao mês selecionado. Busque o extrato novamente.');
        return;
      }
      setPreview(data);
      if (!closed) setSelected(new Set(data.movements.filter(row => row.status === 'NEW').map(row => row.id)));
    } catch (e) {
      if (!controller.signal.aborted) setError(requestError(e, 'Não foi possível consultar o extrato. Tente novamente.'));
    }
  }

  async function importMovements() {
    if (closed || disabled || saving || !preview || preview.month !== month || !account.isActive || !selected.size) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    try {
      const ids = rows.filter(row => row.status !== 'EXISTING' && selected.has(row.id)).map(row => row.id);
      const { data } = await api.post<{ created: number; reused: number }>(`${base}/import`,
        { month, token: preview.token, ids }, { signal: controller.signal, timeout: 60000 });
      if (controller.signal.aborted) return;
      setSaving(false);
      close();
      onImported(data);
    } catch (e) {
      if (controller.signal.aborted) return;
      setSaving(false);
      setError(requestError(e, 'Não foi possível confirmar a importação. Busque o extrato novamente para conferir.'));
    }
  }

  function toggle(ids: string[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  return <>
    <Button type="button" variant="outline" onClick={() => void loadPreview()} disabled={disabled || !account.isActive}
      aria-haspopup="dialog" title={`${link.bankName} ${link.maskedNumber || ''}`.trim()}>
      <Landmark size={16} aria-hidden /> Buscar extrato via Open Finance
    </Button>
    <dialog ref={dialog} aria-labelledby="bank-open-finance-title" onCancel={event => {
      event.preventDefault();
      if (!saving) close();
    }} className="m-auto w-[calc(100%-1rem)] max-w-3xl overflow-hidden rounded-xl border border-border-strong bg-surface p-0 text-text shadow-2xl backdrop:bg-black/60">
      <div className="flex max-h-[90dvh] flex-col text-sm">
        <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
          <div className="min-w-0 break-words">
            <h2 id="bank-open-finance-title" className="text-lg font-semibold">Prévia do Open Finance</h2>
            <p className="text-text-muted">{month.split('-').reverse().join('/')} · {preview?.bankName || link.bankName} {link.maskedNumber} · {account.name}</p>
          </div>
          <Button type="button" variant="outline" className="shrink-0 p-2" disabled={saving} onClick={close} aria-label="Fechar prévia"><X size={17} /></Button>
        </div>
        <div ref={scrollArea} tabIndex={0} role="region" aria-label="Extrato para conferir"
          className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-5">
          {!preview && !error && <p role="status">Buscando o extrato do mês…</p>}
          {preview && <>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              <span>Entradas <strong className="text-tone-emerald">{bankCurrency(preview.credits)}</strong></span>
              <span>Saídas <strong>{bankCurrency(preview.debits)}</strong></span>
              {preview.closingBalance !== null && preview.balanceDate &&
                <span>Saldo em {bankDate(preview.balanceDate)} <strong>{bankCurrency(preview.closingBalance)}</strong></span>}
            </div>
            {preview.warnings.map(warning => <p className="mt-2 break-words text-tone-amber" key={warning}>{warning}</p>)}
            {closed ? <p className="mt-2 text-text-muted">Mês concluído. Reabra o mês para importar movimentos.</p>
              : <p className="mt-2 text-text-muted">Os itens importados ficarão visíveis na conciliação para quem tem acesso a esta conta do Cash. Nenhum lançamento será criado ou alterado.</p>}
            {rows.length === 0 ? <p role="status" className="py-4">Nenhum movimento efetivado neste mês.</p> : <>
              <div className="my-3 flex flex-wrap items-center justify-between gap-2">
                <p>Novos <strong>{newIds.length}</strong> · Para conferir <strong>{review.length}</strong> · Já importados <strong>{rows.length - newIds.length - review.length}</strong></p>
                {review.length > 0 && <Button type="button" variant="outline" disabled={saving} aria-pressed={reviewOnly} onClick={() => { setReviewOnly(!reviewOnly); showPage(1); }}>
                  {reviewOnly ? 'Mostrar todos' : 'Ver itens para conferir'}
                </Button>}
              </div>
              {!closed && !reviewOnly && newIds.length > 0 && <label className="mb-2 flex cursor-pointer items-center gap-3 py-1">
                <input type="checkbox" checked={hasAllNew} disabled={saving} onChange={e => toggle(newIds, e.target.checked)} />
                Selecionar todos os novos{filtered.length > pageSize && ' do mês'}
              </label>}
              <ul aria-label="Movimentos do Open Finance" className="divide-y divide-border border-y border-border">
                {filtered.slice((page - 1) * pageSize, page * pageSize).map(row => {
                  const selectable = !closed && row.status !== 'EXISTING';
                  return <li key={row.id}>
                    <label className={`flex items-start gap-3 py-3 ${selectable ? 'cursor-pointer' : ''}`}>
                      {!closed && <input type="checkbox" className="mt-1 shrink-0" checked={selected.has(row.id)} disabled={!selectable || saving}
                        onChange={e => toggle([row.id], e.target.checked)} aria-label={`Incluir ${row.description} em ${bankDate(row.date)} por ${bankCurrency(row.amount)}. ${movementLabel[row.status]}. ${row.reason || ''}`} />}
                      <span className="min-w-0 flex-1 break-words">
                        <span className="flex flex-wrap justify-between gap-x-3 gap-y-1 font-medium">
                          <span className="min-w-0">{row.description}</span>
                          <span className={`whitespace-nowrap tabular-nums ${Number(row.amount) > 0 ? 'text-tone-emerald' : ''}`}>{bankCurrency(row.amount)}</span>
                        </span>
                        <span className="block text-xs text-text-muted">{bankDate(row.date)} · <span className={row.status === 'REVIEW' ? 'font-semibold text-tone-amber' : ''}>{movementLabel[row.status]}</span></span>
                        {row.descriptionRaw && row.descriptionRaw !== row.description && <span className="block text-xs text-text-muted">Original do banco · {row.descriptionRaw}</span>}
                        {row.category && <span className="block text-xs text-text-muted">Categoria externa · {row.category}</span>}
                        {row.reason && <span className="mt-1 block text-xs text-tone-amber">{row.reason}</span>}
                      </span>
                    </label>
                  </li>;
                })}
              </ul>
              {pageCount > 1 && <nav aria-label="Páginas da prévia" className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="outline" disabled={saving || page === 1} onClick={() => showPage(page - 1)}>Anterior</Button>
                <span role="status">Página {page} de {pageCount}</span>
                <Button type="button" variant="outline" disabled={saving || page === pageCount} onClick={() => showPage(page + 1)}>Próxima</Button>
              </nav>}
            </>}
          </>}
        </div>
        <div className="border-t border-border bg-surface px-4 py-3 sm:px-5">
          {error && <p role="alert" className="mb-2 break-words text-tone-red">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!closed && preview && <span role="status" className="mr-auto">Seleção do mês · {selected.size} de {rows.length}</span>}
            <Button type="button" variant="outline" disabled={saving} onClick={close}>{closed ? 'Fechar' : 'Cancelar'}</Button>
            {error ? <Button type="button" onClick={() => void loadPreview()}>Buscar novamente</Button>
              : !closed && preview && rows.length > 0 && <Button type="button" disabled={saving || disabled || !selected.size}
                onClick={() => void importMovements()}>{saving ? 'Importando…' : 'Importar selecionados'}</Button>}
          </div>
        </div>
      </div>
    </dialog>
  </>;
}
