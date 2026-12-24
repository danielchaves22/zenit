import type { ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CreditCardForm from '@/components/financial/CreditCardForm'
import api from '@/lib/api'

const pushMock = vi.fn()
const addToastMock = vi.fn()
const confirmMock = vi.fn()

let isCompanyOwner = false
let previewLoads = 0

vi.mock('next/router', () => ({
  useRouter: () => ({
    push: pushMock
  })
}))

vi.mock('@/components/financial/BankLogo', () => ({
  default: () => <div data-testid="bank-logo" />
}))

vi.mock('@/components/financial/BankSelect', () => ({
  default: ({
    label,
    value,
    onChange,
    disabled
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean
  }) => (
    <label>
      <span>{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
      >
        <option value="">Selecione um banco</option>
        <option value="1">Nubank</option>
      </select>
    </label>
  )
}))

vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    className,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) => (
    <button className={className} {...props}>
      {children}
    </button>
  )
}))

vi.mock('@/components/ui/Card', () => ({
  Card: ({
    children,
    className
  }: {
    children: ReactNode
    className?: string
  }) => <div className={className}>{children}</div>
}))

vi.mock('@/components/ui/ConfirmationModal', () => ({
  ConfirmationModal: () => <div data-testid="confirmation-modal" />
}))

vi.mock('@/components/ui/CurrencyInput', () => ({
  CurrencyInput: ({
    label,
    value,
    onChange,
    disabled
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean
  }) => (
    <label>
      <span>{label}</span>
      <input
        aria-label={label}
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
      />
    </label>
  )
}))

vi.mock('@/components/ui/Input', () => ({
  Input: ({
    label,
    value = '',
    onChange,
    disabled,
    className,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) => (
    <label className={className}>
      {label ? <span>{label}</span> : null}
      <input value={value} onChange={onChange} disabled={disabled} {...props} />
    </label>
  )
}))

vi.mock('@/components/ui/ToastContext', () => ({
  useToast: () => ({
    addToast: addToastMock
  })
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    isCompanyOwner
  })
}))

vi.mock('@/hooks/useConfirmation', () => ({
  useConfirmation: () => ({
    isOpen: false,
    loading: false,
    options: {
      title: '',
      message: '',
      confirmText: 'Confirmar',
      cancelText: 'Cancelar',
      type: 'info'
    },
    confirm: confirmMock,
    handleConfirm: vi.fn(),
    handleClose: vi.fn()
  })
}))

vi.mock('@/lib/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    put: vi.fn()
  }
}))

function buildAccountResponse() {
  return {
    id: 1,
    name: 'Nubank Daniel',
    type: 'CREDIT_CARD',
    balance: '-50.00',
    bankId: 1,
    bankName: 'Nubank',
    creditLimit: '2500.00',
    cardColor: '#7C3AED',
    statementClosingDay: 10,
    statementDueDay: 17,
    isActive: true
  }
}

describe('CreditCardForm', () => {
  beforeEach(() => {
    isCompanyOwner = false
    previewLoads = 0
    pushMock.mockReset()
    addToastMock.mockReset()
    confirmMock.mockReset()
    vi.mocked(api.get).mockReset()
    vi.mocked(api.post).mockReset()
    vi.mocked(api.delete).mockReset()
    vi.mocked(api.put).mockReset()

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/banks') {
        return Promise.resolve({
          data: [
            {
              id: 1,
              code: '260',
              name: 'Nubank',
              iconSlug: 'nubank'
            }
          ]
        })
      }

      if (url === '/financial/accounts/1') {
        return Promise.resolve({
          data: { ...buildAccountResponse(), creditCardPaymentAccountId: 3 }
        })
      }

      if (url === '/financial/accounts') {
        return Promise.resolve({ data: [
          { id: 2, name: 'Conta bloqueada', isActive: false, purpose: 'GENERAL', type: 'CHECKING' },
          { id: 3, name: 'Conta principal', isActive: true, purpose: 'GENERAL', type: 'CHECKING' },
          { id: 4, name: 'Investimento', isActive: true, purpose: 'GENERAL', type: 'INVESTMENT' },
          { id: 5, name: 'Reserva', isActive: true, purpose: 'GENERAL', type: 'SAVINGS' },
          { id: 6, name: 'Orçamento', isActive: true, purpose: 'BUDGET', type: 'SAVINGS' }
        ] })
      }

      if (url === '/financial/open-finance/links') {
        return Promise.resolve({ data: {
          enabled: true,
          links: [{ accountId: 3, connectionId: 11 }, { accountId: 5, connectionId: 12 }],
          connections: [{ id: 11, bankName: 'Nubank' }, { id: 12, bankName: 'Caixa' }]
        } })
      }

      if (url === '/financial/credit-cards/1/reset/preview') {
        previewLoads += 1
        return Promise.resolve({
          data: {
            card: {
              id: 1,
              name: 'Nubank Daniel',
              currentBalance: previewLoads === 1 ? '-50.00' : '0.00',
              creditLimit: '2500.00'
            },
            preserved: {
              cardMetadata: true
            },
            deleted: {
              transactions: previewLoads === 1 ? 4 : 0,
              creditCardPurchases: previewLoads === 1 ? 3 : 0,
              creditCardInvoices: previewLoads === 1 ? 2 : 0,
              fixedTemplates: previewLoads === 1 ? 1 : 0,
              fixedOccurrences: previewLoads === 1 ? 1 : 0,
              invoicePayments: previewLoads === 1 ? 1 : 0
            },
            balances: {
              affectedAccounts: previewLoads === 1 ? 1 : 0,
              cardBalanceAfterReset: '0.00'
            },
            safeguards: {
              affectsOnlySelectedCard: true,
              budgetsUnaffected: true
            }
          }
        })
      }

      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    vi.mocked(api.post).mockResolvedValue({ data: {} } as any)
    vi.mocked(api.put).mockResolvedValue({ data: buildAccountResponse() } as any)
  })

  it('sugere a conexão da conta pagadora, mas só consulta e vincula o cartão selecionado ao salvar', async () => {
    const user = userEvent.setup()
    vi.mocked(api.post).mockResolvedValueOnce({ data: { accounts: [
      { key: 'used', type: 'CREDIT_CARD', connectionId: 11, name: 'Já usado', linked: true },
      { key: 'other', type: 'CREDIT_CARD', connectionId: 12, name: 'Outro banco' },
      { key: 'bank', type: 'CHECKING', connectionId: 11, name: 'Conta normal' },
      { key: 'card', type: 'CREDIT_CARD', connectionId: 11, name: 'Mastercard', maskedNumber: '•••• 1234' }
    ] } })
    render(<CreditCardForm mode="edit" cardId="1" />)
    const payer = await screen.findByLabelText(/Conta financeira vinculada/)
    const issuer = await screen.findByLabelText('Conexão do banco emissor')
    expect(payer).toHaveValue('3')
    expect(screen.queryByRole('option', { name: /Conta bloqueada|Investimento|Orçamento/ })).not.toBeInTheDocument()
    await user.selectOptions(payer, '5')
    expect(issuer).toHaveValue('12')
    expect(api.post).not.toHaveBeenCalled()
    await user.selectOptions(issuer, '11')
    await user.click(screen.getByRole('button', { name: 'Consultar cartões' }))
    expect(api.post).toHaveBeenCalledWith('/financial/open-finance/card-options', { connectionId: 11 })
    expect(await screen.findByRole('option', { name: /Já vinculado/ })).toBeDisabled()
    expect(screen.queryByRole('option', { name: /Outro banco|Conta normal/ })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Cartão no Open Finance'), 'card')
    expect(api.post).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: /Salvar alteracoes/i }))
    expect(api.put).toHaveBeenCalledWith('/financial/accounts/1', expect.objectContaining({ creditCardPaymentAccountId: 5 }))
    expect(api.post).toHaveBeenCalledWith('/financial/open-finance/accounts/1/link', { key: 'card', connectionId: 11 })
  })

  it('permite remover somente a conta vinculada sem consultar ou alterar o Open Finance', async () => {
    const user = userEvent.setup()
    render(<CreditCardForm mode="edit" cardId="1" />)
    await user.selectOptions(await screen.findByLabelText(/Conta financeira vinculada/), '')
    await user.click(screen.getByRole('button', { name: /Salvar alteracoes/i }))
    expect(api.put).toHaveBeenCalledWith('/financial/accounts/1', expect.objectContaining({ creditCardPaymentAccountId: null }))
    expect(api.post).not.toHaveBeenCalled()
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('mantém a conta pagadora ao desfazer o vínculo de cartão e só desfaz ao confirmar o formulário', async () => {
    const user = userEvent.setup()
    const normalGet = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation((url: string) =>
      url === '/financial/open-finance/links'
        ? Promise.resolve({ data: { enabled: true, links: [{ accountId: 1, bankName: 'Nubank', maskedNumber: '•••• 1234' }] } })
        : normalGet(url))
    render(<CreditCardForm mode="edit" cardId="1" />)
    await user.click(await screen.findByRole('button', { name: 'Desvincular cartão' }))
    expect(api.delete).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: /Salvar alteracoes/i }))
    expect(api.delete).toHaveBeenCalledWith('/financial/open-finance/accounts/1/link')
    expect(vi.mocked(api.put).mock.calls[0][1]).not.toHaveProperty('creditCardPaymentAccountId')
  })

  it('mantém o cadastro em edição se a criação funcionar e o vínculo falhar, sem duplicar o cartão', async () => {
    const user = userEvent.setup()
    vi.mocked(api.post)
      .mockResolvedValueOnce({ data: { accounts: [{ key: 'card', type: 'CREDIT_CARD', connectionId: 11, name: 'Mastercard' }] } })
      .mockResolvedValueOnce({ data: buildAccountResponse() })
      .mockRejectedValueOnce({ response: { data: { error: 'Já existe um vínculo.' } } })
    render(<CreditCardForm mode="create" />)
    await user.type(await screen.findByLabelText('Nome do cartao'), 'Meu cartão')
    await user.type(screen.getByLabelText('Limite do cartao *'), '2000')
    await user.type(screen.getByLabelText('Fechamento *'), '10')
    await user.type(screen.getByLabelText('Vencimento *'), '17')
    await user.selectOptions(screen.getByLabelText('Conexão do banco emissor'), '11')
    await user.click(screen.getByRole('button', { name: 'Consultar cartões' }))
    await user.selectOptions(await screen.findByLabelText('Cartão no Open Finance'), 'card')
    await user.click(screen.getByRole('button', { name: 'Criar Cartao' }))
    expect(await screen.findByText('Editar Cartao')).toBeInTheDocument()
    expect(addToastMock).toHaveBeenCalledWith(expect.stringContaining('Cartão salvo.'), 'error')
    expect(pushMock).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: /Salvar alteracoes/i }))
    expect(vi.mocked(api.post).mock.calls.filter(([url]) => url === '/financial/accounts')).toHaveLength(1)
    expect(api.put).toHaveBeenCalledWith('/financial/accounts/1', expect.anything())
  })

  it('shows the reset danger zone only for company owners', async () => {
    isCompanyOwner = true

    render(<CreditCardForm mode="edit" cardId="1" />)

    expect(await screen.findByText('Editar Cartao')).toBeInTheDocument()
    expect(screen.getByTestId('confirmation-modal')).toBeInTheDocument()
    expect(screen.getByText('Resetar historico deste cartao')).toBeInTheDocument()
  })

  it('hides the reset danger zone for non-owners', async () => {
    isCompanyOwner = false

    render(<CreditCardForm mode="edit" cardId="1" />)

    expect(await screen.findByText('Editar Cartao')).toBeInTheDocument()
    expect(screen.queryByText('Resetar historico deste cartao')).not.toBeInTheDocument()
  })

  it('executes the owner-only reset flow with preview and confirmation text', async () => {
    isCompanyOwner = true
    confirmMock.mockImplementation(
      async (
        _options: unknown,
        onConfirm: () => Promise<void> | void
      ) => {
        await onConfirm()
      }
    )

    const user = userEvent.setup()

    render(<CreditCardForm mode="edit" cardId="1" />)

    expect(await screen.findByText('Resetar historico deste cartao')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Gerar Previa do Reset/i }))

    expect(await screen.findByText('4 transacoes')).toBeInTheDocument()

    await user.click(
      screen.getByLabelText(/Entendo que este reset afeta apenas o cartao atual/i)
    )
    await user.type(screen.getByLabelText('Digite "RESETAR" para confirmar'), 'RESETAR')
    await user.click(screen.getByRole('button', { name: /Executar Reset do Cartao/i }))

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/financial/credit-cards/1/reset', {
        confirmationText: 'RESETAR'
      })
    })

    expect(addToastMock).toHaveBeenCalledWith(
      'Historico do cartao resetado com sucesso',
      'success'
    )
  })
})
