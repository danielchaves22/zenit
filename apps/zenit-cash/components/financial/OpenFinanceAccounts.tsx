import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Landmark, Link2, RefreshCw, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import api from '@/lib/api';
import { bankCurrency, bankTimestamp } from '@/lib/bank-reconciliation';
import { getErrorMessage, getErrorStatus } from '@/lib/http-error';
import {
  getOpenFinanceLinks, openFinanceAccountPath,
  OpenFinanceBalance, OpenFinanceConnection, OpenFinanceLink, OpenFinanceOption
} from '@/lib/open-finance';
import { getAccountTypeLabel } from '@/utils/accounts';
import { OpenFinanceConnections } from './OpenFinanceConnections';

interface CashAccount {
  id: number;
  name: string;
  type: string;
  purpose?: string;
  isActive: boolean;
  balance: string;
}

function eligible(account: CashAccount) {
  return account.isActive && account.purpose === 'GENERAL' && ['CHECKING', 'SAVINGS'].includes(account.type);
}

function BalanceComparison({ balance, account }: { balance: OpenFinanceBalance; account: CashAccount }) {
  const changed = Number(balance.cashBalance) !== Number(account.balance);
  const same = Number(balance.difference) === 0;
  return (
    <div className="mt-3 space-y-2">
      <dl className="grid gap-2 rounded-lg bg-elevated px-3 py-2 text-xs text-text-muted sm:grid-cols-3">
        {[
          ['Disponível no banco', balance.amount],
          ['Cash na consulta', balance.cashBalance],
          ['Banco − Cash', balance.difference, same ? 'text-tone-emerald' : 'text-tone-amber']
        ].map(([label, value, tone]) => (
          <div key={label} className="flex flex-wrap items-center justify-between gap-x-2 sm:block">
            <dt>{label}</dt>
            <dd className={`break-words text-sm font-semibold tabular-nums ${tone || 'text-text'}`}>{bankCurrency(value)}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
        <span>{balance.source === 'CACHED' ? 'Último saldo salvo pela Pluggy' : 'Consulta direta ao banco'}</span>
        <span>{balance.updatedAt ? `Atualização do banco em ${bankTimestamp(balance.updatedAt)}` : 'Banco sem horário de atualização'}</span>
        <span>Consulta em {bankTimestamp(balance.checkedAt)}</span>
        {balance.blocked && Number(balance.blocked) > 0 && <span>Bloqueado no banco {bankCurrency(balance.blocked)}</span>}
        {balance.invested && Number(balance.invested) > 0 && <span>Aplicação automática {bankCurrency(balance.invested)}</span>}
      </div>
      {changed && <p className="text-sm text-tone-amber">O saldo do Cash mudou desde a comparação. Consulte novamente.</p>}
    </div>
  );
}

type EditState = { id: number; kind: 'unlink' } |
  { id: number; kind: 'link'; options: OpenFinanceOption[]; unavailable: string[]; key: string };

export function OpenFinanceAccounts({ accounts }: { accounts: CashAccount[] }) {
  const [links, setLinks] = useState<OpenFinanceLink[] | null>(null);
  const [connections, setConnections] = useState<OpenFinanceConnection[]>();
  const [editingConnection, setEditingConnection] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [busy, setBusy] = useState<number[]>([]);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const controller = useRef<AbortController | null>(null);
  const selectedRow = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // The action buttons are replaced by the editor. Move focus back when it closes.
    if (busy.length || !selectedRow.current) return;
    selectedRow.current.querySelector<HTMLElement>(edit?.kind === 'link' ? 'select' : 'button')?.focus();
    if (!edit) selectedRow.current = null;
  }, [edit?.id, edit?.kind, busy.length]);

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setFailed(false);
    getOpenFinanceLinks(request.signal).then(data => {
      if (!request.signal.aborted && data?.enabled) {
        setLinks(data.links);
        setConnections(data.connections);
      }
    }).catch(error => {
      if (!request.signal.aborted && getErrorStatus(error) !== 403) setFailed(true);
    });
    return () => request.abort();
  }, [attempt]);

  if (failed) return (
    <div role="alert" className="mb-5 flex flex-wrap items-center gap-3 text-sm text-text-muted">
      Não foi possível verificar os vínculos do Open Finance.
      <Button variant="outline" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</Button>
    </div>
  );
  if (!links) return null;
  const rows = accounts.map(account => ({ account, link: links.find(l => l.accountId === account.id) }))
    .filter(({ account, link }) => link || eligible(account));
  if (!rows.length && !connections?.length) return null;
  const canCheck = rows.filter(({ account, link }) => link && eligible(account));
  const linkedCount = rows.filter(row => row.link).length;

  async function run(id: number, action: (base: string, signal: AbortSignal) => Promise<void>) {
    const signal = controller.current!.signal;
    setErrors(prev => ({ ...prev, [id]: '' }));
    setBusy(prev => [...prev, id]);
    try {
      await action(openFinanceAccountPath(id), signal);
    } catch (error) {
      if (signal.aborted) return;
      if (getErrorStatus(error) === 403) {
        setLinks(prev => prev && prev.filter(link => link.accountId !== id));
        setEdit(null);
      }
      setErrors(prev => ({ ...prev, [id]: getErrorMessage(error, 'Não foi possível concluir a operação. Tente novamente.') }));
    } finally {
      setBusy(prev => prev.filter(other => other !== id));
    }
  }

  function checkBalance(id: number) {
    return run(id, async (base, signal) => {
      const { data } = await api.post<OpenFinanceBalance>(`${base}/balance`, {}, { signal });
      setLinks(prev => prev && prev.map(link => link.accountId === id ? { ...link, balance: data } : link));
    });
  }

  function chooseAccount(id: number) {
    return run(id, async (base, signal) => {
      const { data } = await api.post<{ accounts: OpenFinanceOption[]; unavailable?: string[] }>(`${base}/options`, {}, { signal });
      setEdit({ id, kind: 'link', options: data.accounts, unavailable: data.unavailable || [], key: '' });
    });
  }

  function adjustLinkedCount(connectionId: number | undefined, delta: number) {
    if (connectionId === undefined) return;
    setConnections(prev => prev?.map(c => c.id === connectionId
      ? { ...c, linkedCount: Math.max(0, c.linkedCount + delta) } : c));
  }

  function confirm(change: EditState) {
    return run(change.id, async (base, signal) => {
      if (change.kind === 'unlink') {
        await api.delete(`${base}/link`, { signal });
        adjustLinkedCount(links?.find(link => link.accountId === change.id)?.connectionId, -1);
        setLinks(prev => prev && prev.filter(link => link.accountId !== change.id));
      } else {
        const { data } = await api.post<OpenFinanceLink>(`${base}/link`, { key: change.key }, { signal });
        adjustLinkedCount(data.connectionId, 1);
        setLinks(prev => prev && [...prev, data]);
      }
      setEdit(null);
    });
  }

  const accountBusy = !!edit || busy.length > 0;
  const locked = accountBusy || editingConnection;
  return (
    <details className="group mb-5 rounded-xl border border-border bg-surface text-text">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 hover:bg-elevated focus-visible:outline-accent sm:px-5 [&::-webkit-details-marker]:hidden">
        <Landmark aria-hidden size={19} className="shrink-0 text-accent" />
        <span className="flex grow flex-wrap items-baseline gap-x-3">
          <strong className="text-sm font-semibold">Open Finance</strong>
          <span className="text-xs text-text-muted">{linkedCount ? `${linkedCount} ${linkedCount === 1 ? 'conta vinculada' : 'contas vinculadas'}` : 'Vincule suas contas para comparar saldos'}</span>
        </span>
        <ChevronDown aria-hidden size={17} className="shrink-0 text-text-muted group-open:rotate-180" />
      </summary>
      {connections && <OpenFinanceConnections connections={connections} disabled={accountBusy}
        onEditing={setEditingConnection} onChange={setConnections} />}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5">
        <p className="text-sm text-text-muted">Consulte quando quiser. A comparação não altera o saldo do Cash.</p>
        {canCheck.length > 1 && (
          <Button variant="outline" disabled={locked} onClick={() => canCheck.forEach(({ account }) => void checkBalance(account.id))}>
            <RefreshCw size={15} aria-hidden /> Consultar todos os saldos
          </Button>
        )}
      </div>
      {rows.map(({ account, link }) => {
        const { id, name } = account;
        const form = edit?.id === id ? edit : null;
        const waiting = busy.includes(id);
        return (
          <section key={id} ref={element => { if (form && element) selectedRow.current = element; }}
            aria-label={`Open Finance de ${name}`} aria-busy={waiting} className="border-t border-border px-4 py-4 text-sm sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 break-words">
                <h3 className="font-medium">{name}{!account.isActive && ' (inativa)'}</h3>
                <p className="text-xs text-text-muted">
                  {getAccountTypeLabel(account.type)} · {link ? [link.bankName, link.maskedNumber].filter(Boolean).join(' ') : 'Sem vínculo'}
                </p>
              </div>
              {!form && <div className="flex flex-wrap items-center gap-3">
                {link ? <>
                  {eligible(account) && <Button variant="outline" disabled={locked} onClick={() => void checkBalance(id)}>
                    <RefreshCw size={15} aria-hidden /> {waiting ? 'Consultando…' : 'Consultar saldo'}
                  </Button>}
                  <button className="inline-flex items-center gap-1 rounded py-2 text-xs text-text-muted hover:text-tone-red focus-visible:outline-accent disabled:opacity-50" disabled={locked} onClick={() => setEdit({ kind: 'unlink', id })}>
                    <Unlink size={13} aria-hidden /> Desvincular
                  </button>
                </> : <Button variant="outline" disabled={locked || connections?.length === 0} onClick={() => void chooseAccount(id)}>
                  <Link2 size={15} aria-hidden /> {waiting ? 'Buscando contas…' : 'Vincular conta'}
                </Button>}
              </div>}
            </div>
            {form && <div className="mt-3 space-y-3" onKeyDown={event => {
              if (event.key === 'Escape' && !waiting) setEdit(null);
            }}>
              {form.kind === 'link' ? <>
                <label className="block">
                  Conta do Open Finance
                  <select disabled={waiting} value={form.key} onChange={e => setEdit({ ...form, key: e.target.value })}
                    className="mt-1 block w-full max-w-md rounded-lg border border-border bg-background py-2 pl-2 pr-9 text-text focus-visible:outline-accent">
                    <option value="">Selecione a conta</option>
                    {form.options.map(option => (
                      <option key={option.key} value={option.key} disabled={option.linked}>
                        {[option.bankName, option.maskedNumber, getAccountTypeLabel(option.type), option.name, option.linked && '(já vinculada)'].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </select>
                </label>
                {form.unavailable.length > 0 && <p role="status" className="break-words text-tone-amber">
                  Não foi possível consultar {form.unavailable.join(', ')}. Confira a conexão no Passport e tente novamente.
                </p>}
                {!form.options.some(option => !option.linked) && <p role="status">Nenhuma conta disponível. Confira o tipo da conta no Cash e as conexões habilitadas no Pluggy Passport.</p>}
                <p className="text-xs text-text-muted">Os movimentos que você importar ficarão visíveis para quem tem permissão para conciliar esta conta neste espaço.</p>
              </> : <p>Desvincular esta conta do Open Finance? O histórico do Cash e a autorização no Pluggy Passport serão mantidos.</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={waiting} onClick={() => setEdit(null)}>Cancelar</Button>
                <Button variant={form.kind === 'link' ? 'accent' : 'danger'} disabled={waiting || (form.kind === 'link' && !form.key)} onClick={() => void confirm(form)}>
                  {form.kind === 'link' ? 'Confirmar vínculo' : 'Confirmar desvínculo'}
                </Button>
              </div>
            </div>}
            {errors[id] && <p role="alert" className="mt-2 text-sm text-tone-red">{errors[id]}</p>}
            <div aria-live="polite">
              {link?.balance && <BalanceComparison balance={link.balance} account={account} />}
            </div>
          </section>
        );
      })}
    </details>
  );
}
