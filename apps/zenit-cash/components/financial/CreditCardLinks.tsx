import { useEffect, useState } from 'react';
import { Landmark, Link2, RefreshCw, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import api from '@/lib/api';
import { getErrorMessage, getErrorStatus } from '@/lib/http-error';
import {
  getOpenFinanceLinks,
  openFinanceBase,
  type OpenFinanceCardOption,
  type OpenFinanceLinks
} from '@/lib/open-finance';
import { normalizeBankText } from '@/utils/banks';

export type CardLinkChange = { connectionId: number; key: string } | 'unlink' | null;

interface PaymentAccount {
  id: number;
  name: string;
  isActive: boolean;
  purpose: string;
  type: string;
}

interface Props {
  cardId?: number;
  issuer?: string;
  isActive: boolean;
  paymentAccountId: string;
  onPaymentAccountChange: (id: string) => void;
  change: CardLinkChange;
  onChange: (change: CardLinkChange) => void;
  disabled: boolean;
  onLookup: (busy: boolean) => void;
}

const selectStyle = 'block w-full min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm text-text focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-60';

export function CreditCardLinks({
  cardId, issuer, isActive, paymentAccountId, onPaymentAccountChange,
  change, onChange, disabled, onLookup
}: Props) {
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [finance, setFinance] = useState<OpenFinanceLinks>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [manualConnection, setManualConnection] = useState('');
  const [options, setOptions] = useState<OpenFinanceCardOption[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    api.get<PaymentAccount[]>('/financial/accounts', { signal }).then(({ data }) => {
      if (signal.aborted) return;
      setAccounts(data.filter(a => a.isActive && a.purpose === 'GENERAL' && ['CHECKING', 'SAVINGS'].includes(a.type)));
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    getOpenFinanceLinks(signal).then(data => {
      if (!signal.aborted) setFinance(data);
    }).catch(reason => {
      if (!signal.aborted && getErrorStatus(reason) !== 403) setFailed(true);
    });
    return () => controller.abort();
  }, [reload]);

  const connections = finance?.connections ?? [];
  const linked = finance?.links.find(link => link.accountId === cardId);
  const payer = accounts.find(account => account.id === Number(paymentAccountId));
  const paymentConnection = finance?.links.find(link => link.accountId === payer?.id)?.connectionId;
  const suggested = paymentConnection ??
    connections.find(c => issuer && normalizeBankText(c.bankName) === normalizeBankText(issuer))?.id;
  const connectionId = Number(manualConnection) || suggested || (connections.length === 1 ? connections[0].id : 0);

  async function loadCards() {
    setBusy(true);
    onLookup(true);
    setError('');
    setOptions(undefined);
    onChange(null);
    // Keep the chosen connection stable if the user later changes the payment account.
    setManualConnection(String(connectionId));
    try {
      const { data } = await api.post<{ accounts: OpenFinanceCardOption[] }>(
        `${openFinanceBase}/card-options`, { connectionId }
      );
      setOptions(data.accounts.filter(a => a.type === 'CREDIT_CARD' && a.connectionId === connectionId));
    } catch (reason) {
      setError(getErrorMessage(reason, 'Não foi possível consultar os cartões desta conexão.'));
    } finally {
      setBusy(false);
      onLookup(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-border p-4">
      <div className="space-y-1.5">
        <label className="flex items-center gap-2 text-sm font-medium text-text" htmlFor="card-payer">
          <Landmark size={16} aria-hidden className="shrink-0 text-accent" />
          Conta financeira vinculada (opcional)
        </label>
        <select id="card-payer" className={selectStyle} value={paymentAccountId}
          disabled={disabled || (!accounts.length && !paymentAccountId)}
          onChange={event => {
            onPaymentAccountChange(event.target.value);
            if (!change) {
              setManualConnection('');
              setOptions(undefined);
              setError('');
            }
          }}>
          <option value="">Sem conta vinculada</option>
          {paymentAccountId && !payer && <option disabled value={paymentAccountId}>Conta indisponível</option>}
          {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <p className="text-xs text-text-muted">
          O Cash sugere esta conta ao registrar o pagamento da fatura. Você pode escolher outra a cada pagamento.
        </p>
      </div>

      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-amber">
          Não foi possível carregar todos os vínculos.
          <Button type="button" variant="outline" disabled={disabled} onClick={() => setReload(value => value + 1)}>
            Tentar novamente
          </Button>
        </div>
      )}
      {finance?.enabled && (
        <div className="space-y-3 border-t border-border pt-4">
          <h3 className="flex items-center gap-2 text-sm font-medium text-text">
            <Link2 size={16} aria-hidden className="shrink-0 text-accent" />
            Open Finance
          </h3>
          {linked ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="break-words text-sm text-text">{linked.bankName} {linked.maskedNumber}</span>
                <Button type="button" variant="outline" disabled={disabled}
                  onClick={() => onChange(change === 'unlink' ? null : 'unlink')}>
                  <Unlink size={15} aria-hidden />
                  {change === 'unlink' ? 'Manter vínculo' : 'Desvincular cartão'}
                </Button>
              </div>
              {change === 'unlink' ? (
                <p role="status" className="text-sm text-tone-amber">
                  Ao salvar, você remove o vínculo do Open Finance. As compras e faturas do Cash serão mantidas.
                </p>
              ) : linked.active === false ? (
                <p role="alert" className="text-sm text-tone-amber">Confira o banco e o número do cartão. Desvincule e refaça o vínculo para voltar a consultar.</p>
              ) : (
                <p className="text-xs text-text-muted">A conciliação consulta este cartão, mesmo se você mudar a conta pagadora.</p>
              )}
            </>
          ) : !isActive ? (
            <p className="text-sm text-text-muted">Ative o cartão para vinculá-lo ao Open Finance.</p>
          ) : !connections.length ? (
            <p className="text-sm text-text-muted">Adicione uma conexão em Contas para consultar cartões.</p>
          ) : (
            <>
              <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <label htmlFor="card-connection" className="mb-1 block text-sm text-text-muted">Conexão do banco emissor</label>
                  <select id="card-connection" className={selectStyle} disabled={disabled} value={connectionId || ''}
                    onChange={event => {
                      setManualConnection(event.target.value);
                      setOptions(undefined);
                      setError('');
                      onChange(null);
                    }}>
                    <option value="" disabled>Escolha uma conexão</option>
                    {connections.map(c => <option key={c.id} value={c.id}>{c.bankName}</option>)}
                  </select>
                </div>
                <Button type="button" variant="outline" disabled={disabled || !connectionId}
                  onClick={loadCards} className="shrink-0">
                  <RefreshCw size={15} aria-hidden className={busy ? 'animate-spin' : ''} />
                  {busy ? 'Consultando…' : 'Consultar cartões'}
                </Button>
              </div>
              {error && <p role="alert" className="text-sm text-tone-red">{error}</p>}
              {options && !options.length && (
                <p role="status" className="text-sm text-text-muted">Esta conexão não retornou cartões de crédito.</p>
              )}
              {options && options.length > 0 && (
                <div>
                  <label className="mb-1 block text-sm text-text-muted" htmlFor="card-remote">Cartão no Open Finance</label>
                  <select id="card-remote" className={selectStyle} disabled={disabled}
                    value={change && change !== 'unlink' ? change.key : ''}
                    onChange={event => onChange(event.target.value ? { key: event.target.value, connectionId } : null)}>
                    <option value="">Sem vínculo com o Open Finance</option>
                    {options.map(card => (
                      <option key={card.key} value={card.key} disabled={card.linked}>
                        {[card.name, card.maskedNumber, card.linked ? 'Já vinculado' : null].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <p className="text-xs text-text-muted" role="status">
                {change
                  ? 'Salve o cartão para confirmar o vínculo. Nenhuma compra será importada.'
                  : 'Escolha o cartão para consultar as faturas na conciliação. Cada cartão do banco só pode ser vinculado uma vez.'}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
