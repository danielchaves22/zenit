import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import {
  AlertTriangle,
  ArrowLeft,
  CreditCard,
  RefreshCw,
  Save,
  ShieldAlert,
  X
} from 'lucide-react';
import BankLogo from '@/components/financial/BankLogo';
import BankSelect from '@/components/financial/BankSelect';
import { CreditCardLinks, type CardLinkChange } from '@/components/financial/CreditCardLinks';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmationModal } from '@/components/ui/ConfirmationModal';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/ToastContext';
import { useAuth } from '@/contexts/AuthContext';
import { useConfirmation } from '@/hooks/useConfirmation';
import api from '@/lib/api';
import { getErrorMessage } from '@/lib/http-error';
import { openFinanceAccountPath } from '@/lib/open-finance';
import {
  FinancialBank,
  findBankByLegacyFields,
  getBankBySelectValue,
  getBankDisplayName
} from '@/utils/banks';
import {
  DEFAULT_CREDIT_CARD_COLOR,
  getCreditCardTheme,
  normalizeHexColor
} from '@/utils/creditCardAppearance';
import { getAvailableCreditLimit, getUsedCreditLimit } from '@/utils/creditCards';

interface CreditCardAccount {
  id: number;
  name: string;
  type: string;
  balance: string;
  bankId?: number | null;
  bankName?: string | null;
  bankCode?: string | null;
  accountNumber?: string | null;
  creditLimit?: string | null;
  creditCardPaymentAccountId?: number | null;
  cardColor?: string | null;
  statementClosingDay?: number | null;
  statementDueDay?: number | null;
  isActive: boolean;
}

interface CreditCardFormProps {
  mode: 'create' | 'edit';
  cardId?: string;
  onSuccess?: () => void;
  onCancel?: () => void;
}

type CreditCardResetPreview = {
  card: {
    id: number;
    name: string;
    currentBalance: string;
    creditLimit: string | null;
  };
  preserved: {
    cardMetadata: true;
  };
  deleted: {
    transactions: number;
    creditCardPurchases: number;
    creditCardInvoices: number;
    fixedTemplates: number;
    fixedOccurrences: number;
    invoicePayments: number;
  };
  balances: {
    affectedAccounts: number;
    cardBalanceAfterReset: '0.00';
  };
  safeguards: {
    affectsOnlySelectedCard: true;
    budgetsUnaffected: true;
  };
};

function formatCurrency(value: string | number) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(Number(value || 0));
}

export default function CreditCardForm({
  mode: initialMode,
  cardId: initialCardId,
  onSuccess,
  onCancel
}: CreditCardFormProps) {
  const router = useRouter();
  const { addToast } = useToast();
  const { isCompanyOwner } = useAuth();
  const confirmation = useConfirmation();
  const [createdId, setCreatedId] = useState<string>();
  const mode = createdId ? 'edit' : initialMode;
  const cardId = createdId || initialCardId;
  const [linkChange, setLinkChange] = useState<CardLinkChange>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetPreview, setResetPreview] = useState<CreditCardResetPreview | null>(null);
  const [resetPreviewLoading, setResetPreviewLoading] = useState(false);
  const [resetExecuting, setResetExecuting] = useState(false);
  const [resetConfirmationText, setResetConfirmationText] = useState('');
  const [resetAcknowledged, setResetAcknowledged] = useState(false);
  const [banks, setBanks] = useState<FinancialBank[]>([]);
  const [existingCard, setExistingCard] = useState<CreditCardAccount | null>(null);
  const [legacyBankHint, setLegacyBankHint] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    bankId: '',
    accountNumber: '',
    creditCardPaymentAccountId: '',
    creditLimit: '',
    cardColor: DEFAULT_CREDIT_CARD_COLOR,
    statementClosingDay: '',
    statementDueDay: '',
    isActive: true
  });

  useEffect(() => {
    void initializeForm();
  }, [cardId, mode]);

  const selectedBank = useMemo(
    () => getBankBySelectValue(banks, formData.bankId),
    [banks, formData.bankId]
  );

  async function initializeForm() {
    setLoading(true);
    setLinkChange(null);
    setLookingUp(false);

    try {
      const requests: Promise<any>[] = [api.get('/financial/banks')];

      if (mode === 'edit' && cardId) {
        requests.push(api.get(`/financial/accounts/${cardId}`));
      }

      const [banksResponse, cardResponse] = await Promise.all(requests);
      const availableBanks = (banksResponse.data || []) as FinancialBank[];

      setBanks(availableBanks);

      if (mode === 'edit' && cardId) {
        const card = cardResponse?.data as CreditCardAccount;

        if (card.type !== 'CREDIT_CARD') {
          addToast('A conta selecionada nao e um cartao de credito', 'error');
          handleCancel();
          return;
        }

        const matchedBank = findBankByLegacyFields(
          availableBanks,
          card.bankId,
          card.bankCode,
          card.bankName
        );

        setExistingCard(card);
        setLegacyBankHint(card.bankName && !matchedBank ? card.bankName : null);
        setFormData({
          name: card.name,
          bankId: matchedBank ? String(matchedBank.id) : '',
          accountNumber: card.accountNumber || '',
          creditCardPaymentAccountId: card.creditCardPaymentAccountId?.toString() || '',
          creditLimit: card.creditLimit || '',
          cardColor: normalizeHexColor(card.cardColor),
          statementClosingDay: card.statementClosingDay?.toString() || '',
          statementDueDay: card.statementDueDay?.toString() || '',
          isActive: card.isActive
        });
      } else {
        setExistingCard(null);
        setLegacyBankHint(null);
        setResetPreview(null);
        setResetConfirmationText('');
        setResetAcknowledged(false);
      }
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar configuracao do cartao', 'error');
      if (mode === 'edit') {
        handleCancel();
      }
    } finally {
      setLoading(false);
    }
  }

  function handleCancel() {
    if (onCancel) {
      onCancel();
      return;
    }

    router.push('/financial/credit-cards');
  }

  async function loadResetPreview() {
    if (mode !== 'edit' || !cardId) {
      return;
    }

    setResetPreviewLoading(true);

    try {
      const response = await api.get(`/financial/credit-cards/${cardId}/reset/preview`);
      setResetPreview(response.data);
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar previa do reset do cartao', 'error');
    } finally {
      setResetPreviewLoading(false);
    }
  }

  function handleExecuteReset() {
    if (mode !== 'edit' || !cardId) {
      return;
    }

    if (!resetPreview) {
      addToast('Gere a previa do reset antes de continuar', 'error');
      return;
    }

    if (!resetAcknowledged || resetConfirmationText !== 'RESETAR') {
      addToast('Confirme a acao e digite RESETAR para continuar', 'error');
      return;
    }

    confirmation.confirm(
      {
        title: 'Resetar historico do cartao',
        message: `O historico financeiro do cartao ${resetPreview.card.name} sera apagado. Os metadados do cartao serao mantidos, mas compras, faturas, pagamentos e fixas vinculadas serao removidos. Esta acao nao pode ser desfeita pelo sistema.`,
        confirmText: 'Resetar Cartao',
        cancelText: 'Cancelar',
        type: 'danger'
      },
      async () => {
        setResetExecuting(true);

        try {
          await api.post(`/financial/credit-cards/${cardId}/reset`, {
            confirmationText: resetConfirmationText
          });

          addToast('Historico do cartao resetado com sucesso', 'success');
          setResetAcknowledged(false);
          setResetConfirmationText('');
          await Promise.all([initializeForm(), loadResetPreview()]);
        } catch (error: any) {
          addToast(error.response?.data?.error || 'Erro ao resetar historico do cartao', 'error');
          throw error;
        } finally {
          setResetExecuting(false);
        }
      }
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || lookingUp || resetExecuting) return;

    if (!formData.name.trim()) {
      addToast('Nome do cartao e obrigatorio', 'error');
      return;
    }

    if (!formData.creditLimit) {
      addToast('Limite do cartao e obrigatorio', 'error');
      return;
    }

    if (!formData.statementClosingDay || !formData.statementDueDay) {
      addToast('Dia de fechamento e vencimento sao obrigatorios', 'error');
      return;
    }

    if (!/^#[0-9A-Fa-f]{6}$/.test(formData.cardColor.trim())) {
      addToast('Informe uma cor valida no formato #RRGGBB', 'error');
      return;
    }

    setSaving(true);

    try {
      const paymentAccountId = Number(formData.creditCardPaymentAccountId) || null;
      const payload = {
        name: formData.name.trim(),
        type: 'CREDIT_CARD',
        bankId: formData.bankId ? Number(formData.bankId) : null,
        bankName: null,
        bankCode: null,
        accountNumber: formData.accountNumber.trim() || null,
        ...(paymentAccountId === (existingCard?.creditCardPaymentAccountId ?? null)
          ? {}
          : { creditCardPaymentAccountId: paymentAccountId }),
        isActive: formData.isActive,
        allowNegativeBalance: true,
        creditLimit: parseFloat(formData.creditLimit),
        cardColor: normalizeHexColor(formData.cardColor),
        statementClosingDay: Number(formData.statementClosingDay),
        statementDueDay: Number(formData.statementDueDay)
      };

      const { data: saved } = mode === 'create'
        ? await api.post<CreditCardAccount>('/financial/accounts', { ...payload, initialBalance: '0.00' })
        : await api.put<CreditCardAccount>(`/financial/accounts/${cardId}`, payload);
      if (linkChange) {
        const linkPath = `${openFinanceAccountPath(saved.id)}/link`;
        try {
          if (linkChange === 'unlink') await api.delete(linkPath);
          else await api.post(linkPath, linkChange);
        } catch (error) {
          // The Cash account already exists. Retry in edit mode, never create another copy.
          addToast(`Cartão salvo. Não foi possível atualizar o vínculo do Open Finance. ${getErrorMessage(error, 'Tente novamente.')}`, 'error');
          if (mode === 'create') setCreatedId(String(saved.id));
          else await initializeForm();
          return;
        }
      }
      addToast(mode === 'create' ? 'Cartão criado com sucesso' : 'Cartão atualizado com sucesso', 'success');

      if (onSuccess) {
        onSuccess();
      } else {
        router.push('/financial/credit-cards');
      }
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao salvar cartao', 'error');
    } finally {
      setSaving(false);
    }
  }

  const availableLimit = existingCard ? getAvailableCreditLimit(existingCard) : null;
  const usedLimit = existingCard ? getUsedCreditLimit(existingCard) : 0;
  const selectedBankName =
    getBankDisplayName(selectedBank, legacyBankHint) || 'Banco emissor';
  const cardTheme = getCreditCardTheme(formData.cardColor);
  const resetEnabled = mode === 'edit' && Boolean(cardId) && Boolean(isCompanyOwner);
  const resetReady =
    Boolean(resetPreview) &&
    resetAcknowledged &&
    resetConfirmationText === 'RESETAR' &&
    !resetExecuting;
  const actionDisabled = saving || resetExecuting || lookingUp;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            onClick={handleCancel}
            className="flex items-center gap-2"
            disabled={actionDisabled}
          >
            <ArrowLeft size={16} />
            Voltar
          </Button>
          <h1 className="text-2xl font-semibold text-text">
            {mode === 'create' ? 'Novo Cartao' : 'Editar Cartao'}
          </h1>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={handleCancel}
            disabled={actionDisabled}
            className="flex items-center gap-2"
          >
            <X size={16} />
            Cancelar
          </Button>
          <Button
            type="submit"
            form="credit-card-form"
            variant="accent"
            disabled={actionDisabled || loading}
            className="flex items-center gap-2"
          >
            <Save size={16} />
            {saving ? 'Salvando...' : mode === 'create' ? 'Criar Cartao' : 'Salvar alteracoes'}
          </Button>
        </div>
      </div>

      {loading ? (
        <Card>
          <div className="h-80 animate-pulse rounded bg-elevated" />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.7fr)_360px]">
          <div className="min-w-0 space-y-6">
            <Card>
              <form id="credit-card-form" onSubmit={handleSubmit} className="space-y-6">
                <div className="rounded-xl border border-tone-purple/25 bg-tone-purple-soft p-4">
                  <div className="flex items-start gap-3">
                    <CreditCard size={18} className="mt-0.5 text-tone-purple" />
                    <div>
                      <div className="font-medium text-text">Configuracao do cartao</div>
                      <div className="mt-1 text-sm text-text-muted">
                        O cartao usa limite, fechamento e vencimento para gerar as faturas.
                        O pagamento da fatura continua sendo feito na area de Cartoes e Faturas.
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <Input
                    label="Nome do cartao"
                    value={formData.name}
                    onChange={(event) => setFormData({ ...formData, name: event.target.value })}
                    required
                    disabled={actionDisabled}
                    placeholder="Ex: Cartao Empresa Visa"
                  />
                  <BankSelect
                    label="Banco emissor"
                    banks={banks}
                    value={formData.bankId}
                    onChange={(bankId) => {
                      setLegacyBankHint(null);
                      setFormData((previous) => ({ ...previous, bankId }));
                    }}
                    disabled={actionDisabled}
                    placeholder={banks.length === 0 ? 'Nenhum banco cadastrado' : 'Selecione um banco'}
                  />
                </div>

                {legacyBankHint && !selectedBank && (
                  <div className="rounded-lg border border-amber-500/40 bg-tone-amber-soft px-4 py-3 text-sm text-tone-amber">
                    O cartao estava vinculado ao banco legado "{legacyBankHint}". Selecione um banco
                    do catalogo para atualizar esse vinculo.
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <Input
                    label="Numero do cartao (opcional)"
                    value={formData.accountNumber}
                    onChange={(event) =>
                      setFormData({ ...formData, accountNumber: event.target.value })
                    }
                    disabled={actionDisabled}
                    placeholder="Ex: final 1234"
                  />
                  <CurrencyInput
                    label="Limite do cartao *"
                    value={formData.creditLimit}
                    onChange={(value) => setFormData({ ...formData, creditLimit: value })}
                    disabled={actionDisabled}
                  />
                  <div className="grid grid-cols-2 gap-4">
                    <Input
                      label="Fechamento *"
                      type="number"
                      min="1"
                      max="31"
                      value={formData.statementClosingDay}
                      onChange={(event) =>
                        setFormData({ ...formData, statementClosingDay: event.target.value })
                      }
                      disabled={actionDisabled}
                    />
                    <Input
                      label="Vencimento *"
                      type="number"
                      min="1"
                      max="31"
                      value={formData.statementDueDay}
                      onChange={(event) =>
                        setFormData({ ...formData, statementDueDay: event.target.value })
                      }
                      disabled={actionDisabled}
                    />
                  </div>
                </div>

                <CreditCardLinks
                  cardId={existingCard?.id}
                  issuer={selectedBank?.name}
                  isActive={formData.isActive}
                  paymentAccountId={formData.creditCardPaymentAccountId}
                  onPaymentAccountChange={(id) => setFormData(current => ({ ...current, creditCardPaymentAccountId: id }))}
                  change={linkChange}
                  onChange={setLinkChange}
                  disabled={actionDisabled}
                  onLookup={setLookingUp}
                />

                <div>
                  <label className="mb-1 block text-sm font-medium text-text-muted">Cor do cartao</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={formData.cardColor}
                      onChange={(event) =>
                        setFormData({
                          ...formData,
                          cardColor: normalizeHexColor(event.target.value)
                        })
                      }
                      className="h-10 w-12 cursor-pointer rounded border border-border"
                      disabled={actionDisabled}
                    />
                    <Input
                      value={formData.cardColor}
                      onChange={(event) =>
                        setFormData({
                          ...formData,
                          cardColor: event.target.value.toUpperCase()
                        })
                      }
                      placeholder="#1D4ED8"
                      className="mb-0 flex-1"
                      disabled={actionDisabled}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    id="credit-card-is-active"
                    type="checkbox"
                    checked={formData.isActive}
                    onChange={(event) => {
                      if (!event.target.checked && linkChange !== 'unlink') setLinkChange(null);
                      setFormData({ ...formData, isActive: event.target.checked });
                    }}
                    className="h-4 w-4 rounded border-border bg-background text-accent focus:ring-accent"
                    disabled={actionDisabled}
                  />
                  <label htmlFor="credit-card-is-active" className="text-sm text-text-muted">
                    Cartao ativo
                  </label>
                </div>
              </form>
            </Card>

            {resetEnabled && (
              <Card className="border border-tone-red/25">
                <div className="space-y-5 p-6">
                  <div className="flex items-start gap-3">
                    <div className="rounded-lg border border-tone-red/25 bg-tone-red-soft p-2">
                      <ShieldAlert size={20} className="text-tone-red" />
                    </div>
                    <div>
                      <div className="text-lg font-semibold text-text">
                        Resetar historico deste cartao
                      </div>
                      <div className="mt-1 text-sm text-text-muted">
                        Mantem apenas os dados do cartao. Compras, faturas, pagamentos,
                        fixas vinculadas e ocorrencias materializadas deste cartao serao removidos.
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-tone-red/25 bg-tone-red-soft p-4 text-sm text-tone-red">
                    <div className="flex items-start gap-3">
                      <AlertTriangle size={18} className="mt-0.5 text-tone-red" />
                      <div>
                        <div className="font-medium">Acao irreversivel pelo sistema</div>
                        <div className="text-tone-red">
                          O saldo do cartao volta para zero sem gerar transacao de ajuste. As contas
                          usadas para pagar faturas deste cartao terao o impacto revertido.
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-3">
                    <Button
                      variant="outline"
                      onClick={() => void loadResetPreview()}
                      disabled={resetPreviewLoading || actionDisabled}
                      className="flex items-center gap-2"
                    >
                      <RefreshCw size={16} />
                      {resetPreviewLoading ? 'Carregando previa...' : 'Gerar Previa do Reset'}
                    </Button>
                  </div>

                  {resetPreview && (
                    <>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                        <div className="rounded-lg border border-border bg-background p-4">
                          <div className="text-xs uppercase tracking-wide text-text-muted">
                            Cartao
                          </div>
                          <div className="mt-2 space-y-1 text-sm text-text">
                            <div>{resetPreview.card.name}</div>
                            <div>Saldo atual: {formatCurrency(resetPreview.card.currentBalance)}</div>
                            <div>
                              Limite:{' '}
                              {resetPreview.card.creditLimit
                                ? formatCurrency(resetPreview.card.creditLimit)
                                : 'Nao informado'}
                            </div>
                          </div>
                        </div>

                        <div className="rounded-lg border border-border bg-background p-4">
                          <div className="text-xs uppercase tracking-wide text-text-muted">
                            Historico Removido
                          </div>
                          <div className="mt-2 space-y-1 text-sm text-text">
                            <div>{resetPreview.deleted.transactions} transacoes</div>
                            <div>{resetPreview.deleted.creditCardPurchases} compras</div>
                            <div>{resetPreview.deleted.creditCardInvoices} faturas</div>
                            <div>{resetPreview.deleted.invoicePayments} pagamentos</div>
                          </div>
                        </div>

                        <div className="rounded-lg border border-border bg-background p-4">
                          <div className="text-xs uppercase tracking-wide text-text-muted">
                            Fixas e Saldos
                          </div>
                          <div className="mt-2 space-y-1 text-sm text-text">
                            <div>{resetPreview.deleted.fixedTemplates} fixas vinculadas</div>
                            <div>{resetPreview.deleted.fixedOccurrences} ocorrencias</div>
                            <div>{resetPreview.balances.affectedAccounts} contas ajustadas</div>
                            <div>Saldo final do cartao: R$ 0,00</div>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-lg border border-border bg-elevated p-4">
                        <label className="flex items-start gap-3 text-sm text-text">
                          <input
                            type="checkbox"
                            checked={resetAcknowledged}
                            onChange={(event) => setResetAcknowledged(event.target.checked)}
                            disabled={resetExecuting}
                            className="mt-0.5 h-4 w-4 rounded border-border bg-background text-tone-red focus:ring-red-500"
                          />
                          <span>
                            Entendo que este reset afeta apenas o cartao atual e nao pode ser
                            desfeito pelo sistema.
                          </span>
                        </label>

                        <div className="mt-4 max-w-sm">
                          <Input
                            label='Digite "RESETAR" para confirmar'
                            value={resetConfirmationText}
                            onChange={(event) => setResetConfirmationText(event.target.value)}
                            disabled={resetExecuting}
                          />
                        </div>

                        <div className="flex justify-end">
                          <Button
                            variant="danger"
                            onClick={handleExecuteReset}
                            disabled={!resetReady}
                            className="flex items-center gap-2"
                          >
                            <AlertTriangle size={16} />
                            {resetExecuting ? 'Resetando...' : 'Executar Reset do Cartao'}
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </Card>
            )}
          </div>

          <Card>
            <div className="space-y-4">
              <div>
                <div className="text-sm font-medium text-text">Resumo do cartao</div>
                <div className="mt-1 text-sm text-text-muted">
                  {mode === 'create'
                    ? 'O cartao sera criado pronto para compras e acompanhamento de faturas.'
                    : 'Resumo do limite e do saldo atual do cartao.'}
                </div>
              </div>

              <div className="rounded-2xl border p-4" style={cardTheme.cardStyle}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <BankLogo bank={selectedBank} bankName={selectedBankName} size="lg" className="border-white/20" />
                    <div>
                      <div
                        className="text-base font-semibold"
                        style={{ color: cardTheme.primaryTextColor }}
                      >
                        {formData.name.trim() || 'Nome do cartao'}
                      </div>
                      <div
                        className="mt-1 text-sm"
                        style={{ color: cardTheme.secondaryTextColor }}
                      >
                        {selectedBankName}
                      </div>
                    </div>
                  </div>
                  <div
                    className="text-xs font-semibold uppercase tracking-[0.18em]"
                    style={{ color: cardTheme.tertiaryTextColor }}
                  >
                    Cartao
                  </div>
                </div>

                <div className="mt-6 grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <div style={{ color: cardTheme.tertiaryTextColor }}>Limite</div>
                    <div
                      className="mt-1 text-base font-semibold"
                      style={{ color: cardTheme.primaryTextColor }}
                    >
                      {formData.creditLimit ? formatCurrency(formData.creditLimit) : 'Nao informado'}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: cardTheme.tertiaryTextColor }}>Ciclo</div>
                    <div
                      className="mt-1 text-base font-semibold"
                      style={{ color: cardTheme.primaryTextColor }}
                    >
                      {formData.statementClosingDay || '-'} / {formData.statementDueDay || '-'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border bg-elevated p-4">
                <div className="text-xs uppercase tracking-wide text-text-muted">Limite configurado</div>
                <div className="mt-2 text-xl font-semibold text-text">
                  {formData.creditLimit ? formatCurrency(formData.creditLimit) : 'Nao informado'}
                </div>
              </div>

              <div className="rounded-lg border border-border bg-elevated p-4">
                <div className="text-xs uppercase tracking-wide text-text-muted">Ciclo</div>
                <div className="mt-2 text-xl font-semibold text-text">
                  {formData.statementClosingDay || '-'} / {formData.statementDueDay || '-'}
                </div>
                <div className="mt-1 text-xs text-text-muted">Fechamento / vencimento</div>
              </div>

              {existingCard && (
                <>
                  <div className="rounded-lg border border-border bg-elevated p-4">
                    <div className="text-xs uppercase tracking-wide text-text-muted">Limite usado</div>
                    <div className="mt-2 text-xl font-semibold text-text">
                      {formatCurrency(usedLimit)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-border bg-elevated p-4">
                    <div className="text-xs uppercase tracking-wide text-text-muted">Limite disponivel</div>
                    <div
                      className={`mt-2 text-xl font-semibold ${
                        availableLimit !== null && availableLimit < 0
                          ? 'text-tone-orange'
                          : 'text-text'
                      }`}
                    >
                      {availableLimit === null ? 'Nao configurado' : formatCurrency(availableLimit)}
                    </div>
                  </div>
                </>
              )}
            </div>
          </Card>
        </div>
      )}

      <ConfirmationModal
        isOpen={confirmation.isOpen}
        onClose={confirmation.handleClose}
        onConfirm={confirmation.handleConfirm}
        title={confirmation.options.title}
        message={confirmation.options.message}
        confirmText={confirmation.options.confirmText}
        cancelText={confirmation.options.cancelText}
        type={confirmation.options.type}
        loading={confirmation.loading}
      />
    </>
  );
}
