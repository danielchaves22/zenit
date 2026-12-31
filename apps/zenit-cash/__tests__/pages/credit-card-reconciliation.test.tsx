import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CreditCardReconciliationPage from '@/pages/financial/credit-cards/[accountId]/reconciliation'
import api from '@/lib/api'
import { downloadCsvFile } from '@/utils/csv'

const addToastMock = vi.fn()
const scrollIntoViewMock = vi.fn()

const card = {
  id: 1,
  name: 'Cartao de teste',
  bankName: 'Nubank',
  bankCode: 'NUBANK',
  bank: {
    id: 1,
    code: 'NUBANK',
    name: 'Nubank',
    iconSlug: 'nubank',
    displayOrder: 1,
    isActive: true
  }
}

const invoice = {
  id: 101,
  referenceYear: 2026,
  referenceMonth: 9,
  closingDate: '2026-09-10T12:00:00.000Z',
  dueDate: '2026-09-17T12:00:00.000Z',
  status: 'OPEN',
  isProjected: false,
  projectionKey: null
}

const previousInvoice = {
  ...invoice,
  id: 102,
  referenceMonth: 8,
  closingDate: '2026-08-10T12:00:00.000Z',
  dueDate: '2026-08-17T12:00:00.000Z'
}

const category = {
  id: 7,
  name: 'Categoria de teste',
  color: '#2563eb'
}

const targetInvoiceDetail = {
  ...invoice,
  transactions: [
    {
      id: 501,
      description: 'Mercado no Zenit',
      amount: '100.00',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-09-02T12:00:00.000Z',
      dueDate: invoice.dueDate,
      isExternalCreditCardSettlement: false,
      isProjected: false,
      isFixedProjection: false,
      fixedTemplateId: null,
      category
    },
    {
      id: 502,
      description: 'Posto no Zenit',
      amount: '80.00',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-09-03T12:00:00.000Z',
      dueDate: invoice.dueDate,
      isExternalCreditCardSettlement: false,
      isProjected: false,
      isFixedProjection: false,
      fixedTemplateId: null,
      category
    },
    {
      id: 503,
      description: 'Assinatura ambigua no Zenit',
      amount: '59.90',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-09-04T12:00:00.000Z',
      dueDate: invoice.dueDate,
      isExternalCreditCardSettlement: false,
      isProjected: false,
      isFixedProjection: false,
      fixedTemplateId: null,
      category
    },
    {
      id: 504,
      description: 'Sem correspondencia no Zenit',
      amount: '41.00',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-09-05T12:00:00.000Z',
      dueDate: invoice.dueDate,
      isExternalCreditCardSettlement: false,
      isProjected: false,
      isFixedProjection: false,
      fixedTemplateId: null,
      category
    },
    {
      id: 505,
      description: 'Assinatura alternativa no Zenit',
      amount: '59.90',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-09-04T12:00:00.000Z',
      dueDate: invoice.dueDate,
      isExternalCreditCardSettlement: false,
      isProjected: false,
      isFixedProjection: false,
      fixedTemplateId: null,
      category
    },
    {
      id: null,
      description: 'Netflix fixa no Zenit',
      amount: '39.90',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-09-06T12:00:00.000Z',
      dueDate: invoice.dueDate,
      isExternalCreditCardSettlement: false,
      isProjected: true,
      isFixedProjection: true,
      fixedTemplateId: 77,
      occurrenceKey: '77:2026-09',
      category
    },
    {
      id: null,
      description: 'Netflix fixa futura no Zenit',
      amount: '39.90',
      installmentNumber: null,
      totalInstallments: null,
      date: '2026-10-06T12:00:00.000Z',
      dueDate: '2026-10-17T12:00:00.000Z',
      isExternalCreditCardSettlement: false,
      isProjected: true,
      isFixedProjection: true,
      fixedTemplateId: 77,
      occurrenceKey: '77:2026-10',
      category
    }
  ]
}

const previousTargetInvoiceDetail = {
  ...targetInvoiceDetail,
  ...previousInvoice
}

function matchedTransaction(
  id: number,
  description: string,
  amount: string
) {
  return {
    matchKey: `transaction:${id}`,
    matchSource: 'TRANSACTION' as const,
    id,
    fixedTemplateId: null,
    occurrenceKey: null,
    description,
    amount,
    date: '2026-09-02T12:00:00.000Z',
    status: 'COMPLETED',
    installmentNumber: null,
    totalInstallments: null,
    purchaseGroupId: null,
    invoiceReference: '09/2026',
    invoiceStatus: 'OPEN'
  }
}

function previewItem({
  id,
  sequence,
  description,
  amount,
  matches = [],
  status = 'SIMILAR'
}: {
  id: string
  sequence: number
  description: string
  amount: string
  matches?: ReturnType<typeof matchedTransaction>[] | Array<Record<string, unknown>>
  status?: 'SIMILAR' | 'PENDING'
}) {
  return {
    id,
    sequence,
    status,
    reason: status === 'PENDING' ? 'NO_MATCH' : 'DATE_DIVERGENCE',
    kind: 'PURCHASE',
    direction: 'DEBIT',
    amount,
    signedAmount: `-${amount}`,
    purchaseDate: '2026-09-02T12:00:00.000Z',
    datePrecision: 'PURCHASE_DATE',
    installmentNumber: null,
    totalInstallments: null,
    sourceDescription: description,
    sourceSection: 'PURCHASES',
    cardSuffix: '1234',
    canImport: true,
    canImportAsCredit: false,
    nonImportableReason: null,
    categorySuggestion: {
      categoryId: category.id,
      categoryName: category.name,
      categoryColor: category.color,
      categoryIcon: null,
      source: 'RULE',
      reason: 'Categoria anterior'
    },
    matchedTransactions: matches
  }
}

const fixedMatch = {
  matchKey: 'projected-fixed:77:77:2026-09',
  matchSource: 'PROJECTED_FIXED' as const,
  id: null,
  fixedTemplateId: 77,
  occurrenceKey: '77:2026-09',
  description: 'Netflix fixa no Zenit',
  amount: '39.90',
  date: '2026-09-06T12:00:00.000Z',
  status: 'PENDING',
  installmentNumber: null,
  totalInstallments: null,
  purchaseGroupId: null,
  invoiceReference: '09/2026',
  invoiceStatus: 'OPEN'
}

const previewItems = [
  previewItem({
    id: 'bank-market',
    sequence: 1,
    description: 'Mercado no arquivo',
    amount: '100.00',
    matches: [matchedTransaction(501, 'Mercado no Zenit', '100.00')]
  }),
  previewItem({
    id: 'bank-gas',
    sequence: 2,
    description: 'Posto no arquivo',
    amount: '80.00',
    matches: [matchedTransaction(502, 'Posto no Zenit', '80.00')]
  }),
  previewItem({
    id: 'bank-ambiguous-a',
    sequence: 3,
    description: 'Assinatura ambigua A no arquivo',
    amount: '59.90',
    matches: [
      matchedTransaction(503, 'Assinatura ambigua no Zenit', '59.90'),
      matchedTransaction(505, 'Assinatura alternativa no Zenit', '59.90')
    ]
  }),
  previewItem({
    id: 'bank-ambiguous-b',
    sequence: 4,
    description: 'Assinatura ambigua B no arquivo',
    amount: '59.90',
    matches: [matchedTransaction(503, 'Assinatura ambigua no Zenit', '59.90')]
  }),
  previewItem({
    id: 'bank-fixed',
    sequence: 5,
    description: 'Netflix no arquivo',
    amount: '39.90',
    matches: [fixedMatch]
  }),
  previewItem({
    id: 'bank-pending',
    sequence: 6,
    description: 'Pendente no arquivo',
    amount: '25.00',
    status: 'PENDING'
  })
]

const preview = {
  statement: {
    sourceType: 'NUBANK_CSV',
    fileName: 'fatura.csv',
    dueDate: invoice.dueDate,
    totalAmount: '364.70',
    parsedNetAmount: '-364.70',
    referenceYear: 2026,
    referenceMonth: 9
  },
  summary: {
    totalItems: previewItems.length,
    okCount: 0,
    similarCount: 5,
    pendingCount: 1,
    notImportableCount: 0,
    importableCount: previewItems.length,
    importableAmount: '-364.70',
    okAmount: '0.00',
    similarAmount: '-339.70',
    pendingAmount: '-25.00',
    notImportableAmount: '0.00'
  },
  valueComparison: {
    status: 'UNEXPLAINED',
    file: {
      reportedTotalAmount: null,
      comparableAmount: '364.70',
      debitAmount: '364.70',
      creditAmount: '0.00',
      paymentAmount: '0.00',
      balanceAmount: '0.00',
      netAmount: '-364.70',
      comparableItemCount: 6,
      creditCount: 0,
      paymentCount: 0
    },
    zenit: {
      totalAmount: '380.70',
      itemCount: 6
    },
    differenceAmount: '16.00',
    absoluteDifferenceAmount: '16.00',
    explainedDifferenceAmount: '75.90',
    unexplainedDifferenceAmount: '-59.90',
    pairedCount: 3,
    exactAmountCount: 3,
    amountDivergenceCount: 0,
    missingCount: 1,
    extraCount: 2,
    ambiguousCount: 2,
    amountDivergences: [],
    missingItems: [
      {
        itemId: 'bank-pending',
        description: 'Pendente no arquivo',
        amount: '25.00'
      }
    ],
    extraItems: [
      {
        matchKey: 'transaction:504',
        transactionId: 504,
        description: 'Sem correspondencia no Zenit',
        amount: '41.00'
      },
      {
        matchKey: 'transaction:505',
        transactionId: 505,
        description: 'Assinatura alternativa no Zenit',
        amount: '59.90'
      }
    ],
    ambiguousItems: [
      {
        itemId: 'bank-ambiguous-a',
        description: 'Assinatura ambigua A no arquivo',
        amount: '59.90'
      },
      {
        itemId: 'bank-ambiguous-b',
        description: 'Assinatura ambigua B no arquivo',
        amount: '59.90'
      }
    ]
  },
  items: previewItems
}

const reconciliationSession = {
  id: 301,
  accountId: 1,
  referenceYear: 2026,
  referenceMonth: 9,
  sourceType: 'NUBANK_CSV',
  fileName: 'fatura.csv',
  fileHash: 'sha256-fatura',
  status: 'OPEN',
  revision: 1,
  createdBy: 11,
  updatedBy: 11,
  completedAt: null,
  completedBy: null,
  createdAt: '2026-09-09T12:00:00.000Z',
  updatedAt: '2026-09-09T12:00:00.000Z'
}

type ItemResolution =
  | 'PENDING'
  | 'IMPORTED'
  | 'LINKED_FIXED'
  | 'CONFIRMED_EXISTING'
  | 'IGNORED'

function buildWorkspace({
  sourcePreview = preview,
  referenceMonth = sourcePreview.statement.referenceMonth,
  revision = 1,
  status = 'OPEN',
  resolutions = {},
  transactionIds = {},
  resolutionData = {}
}: {
  sourcePreview?: any
  referenceMonth?: number
  revision?: number
  status?: 'OPEN' | 'COMPLETED'
  resolutions?: Record<string, ItemResolution>
  transactionIds?: Record<string, number[]>
  resolutionData?: Record<string, Record<string, unknown>>
} = {}) {
  const items = sourcePreview.items.map((item: any) => {
    const resolution = resolutions[item.id] || 'PENDING'
    const terminal = item.status === 'NOT_IMPORTABLE' || resolution !== 'PENDING'

    return {
      ...item,
      progress: {
        itemId: item.id,
        identityKey: `identity:${item.id}`,
        resolution,
        resolutionData: resolutionData[item.id] || null,
        terminal,
        transactionIds: transactionIds[item.id] || [],
        resolvedAt: resolution === 'PENDING' ? null : '2026-09-09T13:00:00.000Z',
        resolvedBy: resolution === 'PENDING' ? null : 11
      }
    }
  })
  const resolutionValues: ItemResolution[] = items.map(
    (item: any) => item.progress.resolution
  )
  const count = (resolution: ItemResolution) =>
    resolutionValues.filter((value: ItemResolution) => value === resolution).length

  return {
    session: {
      ...reconciliationSession,
      id: referenceMonth === 9 ? 301 : 302,
      referenceMonth,
      revision,
      status,
      completedAt: status === 'COMPLETED' ? '2026-09-09T14:00:00.000Z' : null,
      completedBy: status === 'COMPLETED' ? 11 : null
    },
    preview: {
      ...sourcePreview,
      items
    },
    progress: {
      totalCount: items.length,
      resolvedCount: items.filter((item: any) => item.progress.terminal).length,
      pendingCount: items.filter((item: any) => !item.progress.terminal).length,
      importedCount: count('IMPORTED'),
      linkedFixedCount: count('LINKED_FIXED'),
      confirmedExistingCount: count('CONFIRMED_EXISTING'),
      ignoredCount: count('IGNORED')
    },
    events: []
  }
}

const openWorkspace = buildWorkspace()

vi.mock('next/router', () => ({
  useRouter: () => ({
    isReady: true,
    pathname: '/financial/credit-cards/[accountId]/reconciliation',
    query: { accountId: '1' },
    replace: vi.fn()
  })
}))

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  )
}))

vi.mock('@/components/layout/DashboardLayout', () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/ui/AccessGuard', () => ({
  PageGuard: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('@/components/ui/Breadcrumb', () => ({
  Breadcrumb: () => null
}))

vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    variant: _variant,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & {
    children: ReactNode
    variant?: string
  }) => <button {...props}>{children}</button>
}))

vi.mock('@/components/ui/Card', () => ({
  Card: ({ children, className = '' }: { children: ReactNode; className?: string }) => (
    <section className={className}>{children}</section>
  )
}))

vi.mock('@/components/ui/AutoCompleteInput', () => ({
  AutocompleteInput: ({
    value,
    onChange,
    label,
    placeholder,
    disabled
  }: {
    value: string
    onChange: (value: string) => void
    label?: string
    placeholder?: string
    disabled?: boolean
  }) => (
    <input
      value={value}
      aria-label={label || placeholder || 'Descricao'}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}))

vi.mock('@/components/financial/CategorySelect', () => ({
  default: ({
    value,
    onChange,
    categories,
    disabled
  }: {
    value: string
    onChange: (value: string) => void
    categories: Array<{ id: number; name: string }>
    disabled?: boolean
  }) => (
    <select
      aria-label="Categoria do lancamento"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">Selecione</option>
      {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
    </select>
  )
}))

vi.mock('@/components/ui/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock })
}))

vi.mock('@/lib/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn()
  }
}))

vi.mock('@/utils/csv', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/csv')>(),
  downloadCsvFile: vi.fn()
}))

async function renderAnalyzedPage({
  targetInvoiceKey,
  statementFile
}: {
  targetInvoiceKey?: string
  statementFile?: File
} = {}) {
  const user = userEvent.setup()
  render(<CreditCardReconciliationPage />)

  await screen.findByText('Escolher arquivo')
  if (targetInvoiceKey) {
    const targetInvoiceSelect = screen.getByRole('combobox')
    await waitFor(() => expect(targetInvoiceSelect).toBeEnabled())
    await user.selectOptions(targetInvoiceSelect, targetInvoiceKey)
    expect(targetInvoiceSelect).toHaveValue(targetInvoiceKey)
  }

  const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
  await waitFor(() => expect(fileInput).toBeEnabled())
  await user.upload(fileInput, statementFile || new File(['date,description,amount'], 'fatura.csv', {
    type: 'text/csv'
  }))

  const analyzeButton = screen.getByRole('button', { name: 'Analisar fatura' })
  await waitFor(() => expect(analyzeButton).toBeEnabled())
  await user.click(analyzeButton)
  await screen.findByText('Mercado no arquivo')

  return user
}

async function openSideBySideView() {
  const user = await renderAnalyzedPage()
  await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))

  return {
    user,
    zenitRegion: screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' }),
    fileRegion: screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
  }
}

function getFileItem(region: HTMLElement, itemId: string) {
  const item = region.querySelector(`[data-reconciliation-item-id="${itemId}"]`)
  expect(item).toBeTruthy()
  return item as HTMLElement
}

function getFileSelectionButton(region: HTMLElement, itemId: string, name: RegExp) {
  const item = getFileItem(region, itemId)
  const button = within(item).getByRole('button', { name })
  const checkbox = within(item).getByRole('checkbox')

  expect(button).not.toContainElement(checkbox)
  return button
}

function getZenitItem(region: HTMLElement, transactionKey: string) {
  const item = region.querySelector(
    `[data-reconciliation-transaction-key="${transactionKey}"]`
  )
  expect(item).toBeTruthy()
  return item as HTMLElement
}

function expectRegionToHaveOwnScroll(region: HTMLElement) {
  expect(region.className).toContain('min-h-0')
  expect(region.className).toMatch(/overflow-(?:auto|y-auto|y-scroll)/)
  expect(region.className).toContain('overscroll-contain')
}

describe('CreditCardReconciliationPage comparison views', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal(
      'confirm',
      vi.fn(() => {
        throw new Error('Native window.confirm must not be used')
      })
    )
    scrollIntoViewMock.mockReset()
    Element.prototype.scrollIntoView = scrollIntoViewMock

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/open-finance/links') {
        return Promise.resolve({ data: { enabled: false, links: [] } })
      }
      if (url === '/financial/credit-cards') {
        return Promise.resolve({ data: [card] })
      }

      if (url === '/financial/credit-cards/1/invoices') {
        return Promise.resolve({ data: [invoice] })
      }

      if (url === '/financial/categories') {
        return Promise.resolve({ data: [category] })
      }

      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }

      if (url === '/financial/credit-cards/1/refundable-purchases') {
        return Promise.resolve({ data: [] })
      }

      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({
          data: { session: null, preview: null, progress: null, events: [] }
        })
      }

      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions') {
        return Promise.resolve({ data: openWorkspace })
      }

      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('Open Finance', () => {
    const billsUrl = '/financial/open-finance/accounts/1/bills'
    const bills = {
      bankName: 'Nubank', maskedNumber: '•••• 1234',
      bills: [{ key: 'f'.repeat(64), dueDate: '2026-09-18', totalAmount: '365.20' }],
      unassigned: [{ key: 'a'.repeat(64), date: '2026-09-20', amount: '45.20', description: 'Compra sem identificação de fatura', status: 'PENDING' }]
    }
    const bankItem = {
      ...previewItems[0], reason: 'EXACT', status: 'SIMILAR', operationalMatchState: 'UNCONFIRMED',
      openFinance: { merchant: 'Mercado', descriptionRaw: 'MERCADO LOJA 2', category: 'Compras de mercado' }
    }
    const sourcePreview = {
      ...preview,
      statement: { ...preview.statement, sourceType: 'OPEN_FINANCE', fileName: null, totalAmount: '365.20', openFinance: { billKey: bills.bills[0].key } },
      items: [bankItem, { ...previewItems[5], totalInstallments: 3, installmentNumber: 2, openFinance: {} }]
    }

    function setup({ linked = true, unsupported = false, crossMonth = false, empty = false, paid = false, unassigned = bills.unassigned } = {}) {
      const fallback = vi.mocked(api.get).getMockImplementation()!
      vi.mocked(api.get).mockImplementation((url: string) => {
        if (url === '/financial/open-finance/links') {
          const link = { accountId: 1, bankName: bills.bankName, maskedNumber: bills.maskedNumber, active: true, type: 'CREDIT_CARD' }
          return Promise.resolve({ data: { enabled: true, links: linked ? [link] : [] } })
        }
        if (url === billsUrl) return Promise.resolve({ data: { ...bills, bills: empty ? [] : bills.bills, unassigned } })
        if (url === '/financial/credit-cards' && unsupported) {
          return Promise.resolve({ data: [{ id: 1, name: 'Cartão de outro emissor', statementClosingDay: 28, statementDueDay: 8 }] })
        }
        if (crossMonth && url === '/financial/credit-cards/1/invoices') {
          return Promise.resolve({ data: paid ? [{ ...previousInvoice, status: 'PAID', dueDate: invoice.dueDate }] : [] })
        }
        if (crossMonth && url.includes('/reconciliation/sessions/')) {
          return Promise.resolve({ data: { session: null, preview: null, progress: null, events: [] } })
        }
        return fallback(url)
      })
      vi.mocked(api.post).mockResolvedValue({ data: buildWorkspace({ sourcePreview }) })
      const user = userEvent.setup()
      render(<CreditCardReconciliationPage />)
      return user
    }

    it('vincula pelo cadastro e mantém a opção de arquivo sem consultar o banco', async () => {
      setup({ linked: false })
      expect(await screen.findByRole('link', { name: 'Vincular cartão' })).toHaveAttribute('href', '/financial/credit-cards/1')
      expect(screen.getByText('Escolher arquivo')).toBeInTheDocument()
      expect(vi.mocked(api.get).mock.calls.some(([url]) => url === billsUrl)).toBe(false)
    })

    it('consulta manualmente, separa compras sem fatura e envia apenas a chave selecionada', async () => {
      const user = setup()
      const load = await screen.findByRole('button', { name: 'Consultar Open Finance' })
      expect(vi.mocked(api.get).mock.calls.some(([url]) => url === billsUrl)).toBe(false)
      await user.click(load)
      await user.click(await screen.findByText('Sem fatura identificada (1)'))
      expect(screen.getByText('Compra sem identificação de fatura')).toBeVisible()
      expect(within(screen.getByRole('list', { name: 'Lançamentos sem fatura' })).queryByRole('button')).not.toBeInTheDocument()
      const analyze = screen.getByRole('button', { name: 'Analisar fatura' })
      expect(analyze).toBeDisabled()
      await user.selectOptions(screen.getByRole('combobox', { name: 'Fatura no Open Finance' }), bills.bills[0].key)
      expect(api.post).not.toHaveBeenCalled()
      await user.click(analyze)
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions', {
        sourceType: 'OPEN_FINANCE', billKey: bills.bills[0].key, targetReferenceYear: 2026, targetReferenceMonth: 9
      })
      const summary = within(await screen.findByRole('region', { name: 'Resumo da fatura em conciliação' }))
      expect(summary.getByText(/365,20/)).toBeVisible()
      expect(summary.getByText(/15,50/)).toBeVisible()
      expect(screen.getByText('A importação cria apenas a parcela desta fatura.')).toBeVisible()
      const market = within(screen.getByText('Mercado no arquivo').closest('section')!)
      expect(market.getByText('Original do banco · MERCADO LOJA 2')).toBeVisible()
      expect(market.getByText('Categoria do banco · Compras de mercado')).toBeVisible()
      expect(market.getByRole('checkbox')).toBeDisabled()
      expect(market.queryByRole('button', { name: 'Importar este item' })).not.toBeInTheDocument()
      await user.selectOptions(market.getByRole('combobox', { name: 'Selecionar contraparte na fatura do Zenit' }), 'transaction:501')
      expect(api.post).toHaveBeenCalledTimes(1)
      await user.click(market.getByRole('button', { name: 'Confirmar correspondencia existente' }))
      expect(api.post).toHaveBeenLastCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/items/bank-market/decision',
        { expectedRevision: 1, decision: 'CONFIRM_EXISTING', transactionIds: [501] })
      await user.click(screen.getByRole('button', { name: 'Resumo da conferência de valores' }))
      expect(screen.getByText('Total comparável do Open Finance')).toBeVisible()
      expect(screen.queryByRole('button', { name: /Solicitar parecer da IA/ })).not.toBeInTheDocument()
    })

    it('inicia uma provisória apenas com os itens escolhidos e impede concluir até a fatura definitiva', async () => {
      const user = setup({ empty: true })
      const movement = bills.unassigned[0]
      const provisional = buildWorkspace({
        sourcePreview: {
          ...sourcePreview,
          statement: { ...sourcePreview.statement, openFinance: { provisional: true }, totalAmount: movement.amount },
          items: [{ ...bankItem, id: movement.key }]
        },
        resolutions: { [movement.key]: 'IGNORED' }
      })
      provisional.session.sourceType = 'OPEN_FINANCE'
      vi.mocked(api.post).mockResolvedValueOnce({ data: provisional })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      await user.click(await screen.findByText('Sem fatura identificada (1)'))
      const checkbox = screen.getByRole('checkbox', { name: /Compra sem identificação/ })
      expect(checkbox).not.toBeChecked()
      await user.click(checkbox)
      expect(screen.getByText(/1 selecionado .*45,20/)).toBeVisible()
      expect(api.post).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Iniciar provisória' }))
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions', {
        sourceType: 'OPEN_FINANCE', provisionalItemKeys: [movement.key], targetReferenceYear: 2026, targetReferenceMonth: 9
      })
      const summary = within(await screen.findByRole('region', { name: 'Resumo da fatura em conciliação' }))
      expect(summary.getByText('Provisória')).toBeVisible()
      expect(summary.getByText('Total parcial')).toBeVisible()
      expect(summary.getByText(/45,20/)).toBeVisible()
      expect(summary.getByRole('button', { name: 'Concluir' })).toBeDisabled()
      expect(summary.getByRole('button', { name: 'Atualizar fatura' })).toBeEnabled()
      await user.click(screen.getByRole('button', { name: 'Escolher outra fatura' }))
      await user.click(screen.getByText('Sem fatura identificada (1)'))
      await user.click(screen.getByRole('checkbox', { name: /Compra sem identificação/ }))
      expect(screen.getByRole('button', { name: 'Iniciar provisória' })).toBeDisabled()
      expect(screen.getByText(/Esta referência já tem uma provisória/)).toBeVisible()
    })

    it('marca e desmarca só as compras elegíveis antes de iniciar a provisória', async () => {
      const first = bills.unassigned[0]
      const second = { ...first, key: 'b'.repeat(64), description: 'Café', amount: '7.90', status: 'POSTED' }
      const assigned = { ...first, key: 'c'.repeat(64), description: 'Outra competência', assignedReference: '08/2026' }
      const user = setup({ unassigned: [first, assigned, second, { ...first, key: '', description: 'Sem chave' }] })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      await user.click(await screen.findByText('Sem fatura identificada (4)'))
      const group = within(screen.getByRole('group', { name: 'Compras sem fatura identificada' }))
      const firstBox = group.getByRole('checkbox', { name: /Compra sem identificação/ })
      const secondBox = group.getByRole('checkbox', { name: /Café/ })
      await user.click(firstBox)
      await user.click(group.getByRole('button', { name: 'Marcar tudo' }))
      expect(firstBox).toBeChecked()
      expect(secondBox).toBeChecked()
      expect(group.getByRole('checkbox', { name: /Outra competência/ })).not.toBeChecked()
      expect(group.getByRole('checkbox', { name: /Sem chave/ })).not.toBeChecked()
      expect(group.getByRole('status')).toHaveTextContent(/2 selecionados .*53,10/)
      await user.click(group.getByRole('button', { name: 'Desmarcar tudo' }))
      expect(firstBox).not.toBeChecked()
      expect(secondBox).not.toBeChecked()
      expect(group.getByRole('status')).toHaveTextContent(/0 selecionados .*0,00/)
      expect(screen.getByRole('button', { name: 'Analisar fatura' })).toBeDisabled()
      await user.click(group.getByRole('button', { name: 'Marcar tudo' }))
      expect(api.post).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Iniciar provisória' }))
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions', {
        sourceType: 'OPEN_FINANCE', provisionalItemKeys: [first.key, second.key], targetReferenceYear: 2026, targetReferenceMonth: 9
      })
    })

    it('desabilita a seleção em lote quando todas as compras pertencem a outra conciliação', async () => {
      const assigned = { ...bills.unassigned[0], assignedReference: '08/2026' }
      const user = setup({ unassigned: [assigned] })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      await user.click(await screen.findByText('Sem fatura identificada (1)'))
      const group = within(screen.getByRole('group', { name: 'Compras sem fatura identificada' }))
      expect(group.getByRole('checkbox')).toBeDisabled()
      expect(group.getByRole('button', { name: 'Marcar tudo' })).toBeDisabled()
    })

    it('separa a seleção provisória da definitiva e limpa a marcação ao consultar novamente', async () => {
      const user = setup()
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      await user.click(await screen.findByText('Sem fatura identificada (1)'))
      const checkbox = screen.getByRole('checkbox', { name: /Compra sem identificação/ })
      const origin = screen.getByRole('combobox', { name: 'Fatura no Open Finance' })
      await user.click(checkbox)
      await user.selectOptions(origin, bills.bills[0].key)
      expect(checkbox).not.toBeChecked()
      expect(screen.getByRole('button', { name: 'Analisar fatura' })).toBeEnabled()
      await user.click(checkbox)
      expect(origin).toHaveValue('')
      await user.click(screen.getByRole('button', { name: 'Atualizar faturas' }))
      await waitFor(() => expect(checkbox).not.toBeChecked())
      expect(screen.getByRole('button', { name: 'Analisar fatura' })).toBeDisabled()
      expect(api.post).not.toHaveBeenCalled()
    })

    it.each([false, true])('sugere a categoria mais usada com a descrição sem importar o item (histórico local %s)', async (local) => {
      const frequent = { ...category, id: 8, name: 'Estacionamento' }
      const fallback = vi.mocked(api.get).getMockImplementation()!
      vi.mocked(api.get).mockImplementation((url: string) => url === '/financial/categories'
        ? Promise.resolve({ data: [category, frequent] })
        : fallback(url))
      const user = setup()
      const description = 'Estacionamento da Praça'
      const reason = 'Categoria usada em 6 lançamentos com esta descrição.'
      const descriptionHistoryReason = 'Descrição confirmada em 6 de 7 conciliações (contas e cartões).'
      const pendingItem = {
        ...previewItems[5], sourceDescription: 'Garagem Central', openFinance: { category: 'Parking' },
        suggestedDescription: description, descriptionHistoryReason,
        historyOptions: local ? [{ description, categoryId: category.id, categoryName: category.name, count: 1 }] : [],
        categorySuggestion: {
          ...previewItems[5].categorySuggestion, categoryId: frequent.id, categoryName: frequent.name,
          source: 'HISTORY', descriptionFrequency: 6, reason
        }
      }
      vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({
        sourcePreview: { ...sourcePreview, items: [bankItem, pendingItem] }
      }) })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Fatura no Open Finance' }), bills.bills[0].key)
      await user.click(screen.getByRole('button', { name: 'Analisar fatura' }))
      const pending = within((await screen.findByText(pendingItem.sourceDescription)).closest('section')!)
      const field = pending.getByRole('combobox', { name: 'Categoria do lancamento' })
      const name = pending.getByRole('textbox', { name: 'Descrição a lançar' })
      expect(name).toHaveValue(description)
      expect(field).toHaveValue('8')
      expect(pending.getByText(descriptionHistoryReason)).toBeVisible()
      expect(pending.queryByText(/última conciliação/i)).not.toBeInTheDocument()
      expect(pending.getByText(reason)).toBeVisible()
      expect(pending.queryByText(/Sugestão inicial/)).not.toBeInTheDocument()
      expect(pending.getByRole('checkbox')).not.toBeChecked()
      expect(api.post).toHaveBeenCalledTimes(1)

      if (local) {
        await user.type(name, ' Sul')
        expect(pending.queryByText(reason)).not.toBeInTheDocument()
        await user.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}')
        expect(pending.getByText(reason)).toBeVisible()
        await user.selectOptions(field, '7')
        expect(pending.queryByText(reason)).not.toBeInTheDocument()
      }
      await user.click(pending.getByRole('button', { name: 'Importar este item' }))
      expect(api.post).toHaveBeenLastCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
        expectedRevision: 1,
        selectedItems: [{ itemId: 'bank-pending', action: 'IMPORT', description, categoryId: local ? category.id : frequent.id }]
      })
    })

    it('aceita emissor sem arquivo e usa a referência por fechamento quando o vencimento é no mês seguinte', async () => {
      const user = setup({ unsupported: true, crossMonth: true })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      expect(screen.queryByText('Escolher arquivo')).not.toBeInTheDocument()
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Fatura no Open Finance' }), bills.bills[0].key)
      expect(screen.getByRole('combobox', { name: 'Fatura no Cash' })).toHaveValue('2026-08')
      const analyze = screen.getByRole('button', { name: 'Analisar fatura' })
      await waitFor(() => expect(analyze).toBeEnabled())
      await user.click(analyze)
      expect(api.post).toHaveBeenCalledWith('/financial/credit-cards/1/reconciliation/sessions', {
        sourceType: 'OPEN_FINANCE', billKey: bills.bills[0].key, targetReferenceYear: 2026, targetReferenceMonth: 8
      })
    })

    it('não substitui uma fatura por lançamentos avulsos quando não há faturas', async () => {
      const user = setup({ empty: true })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      expect(await screen.findByText(/ainda não informou faturas/)).toBeVisible()
      expect(screen.getByRole('button', { name: 'Analisar fatura' })).toBeDisabled()
      await user.click(screen.getByRole('button', { name: 'Usar arquivo' }))
      expect(screen.getByText('Escolher arquivo')).toBeVisible()
      expect(api.post).not.toHaveBeenCalled()
    })

    it('bloqueia a referência já paga mesmo quando o vencimento pertence ao mês seguinte', async () => {
      const user = setup({ unsupported: true, crossMonth: true, paid: true })
      await user.click(await screen.findByRole('button', { name: 'Consultar Open Finance' }))
      expect(await screen.findByRole('option', { name: /18\/09\/2026/ })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Analisar fatura' })).toBeDisabled()
      expect(api.post).not.toHaveBeenCalled()
    })
  })

  it.each([
    { fileName: 'fatura.ofx', type: 'application/x-ofx', sourceType: 'NUBANK_OFX' },
    { fileName: 'fatura.OFX', type: '', sourceType: 'NUBANK_OFX' },
    { fileName: 'fatura.ofx', type: 'application/octet-stream', sourceType: 'NUBANK_OFX' },
    { fileName: 'fatura.csv', type: 'text/csv', sourceType: 'NUBANK_CSV' }
  ])('envia $fileName ($type) com a fonte $sourceType', async ({ fileName, type, sourceType }) => {
    const sourcePreview = {
      ...preview,
      statement: { ...preview.statement, sourceType, fileName }
    }
    const workspace = buildWorkspace({ sourcePreview })
    workspace.session = { ...workspace.session, sourceType, fileName }
    vi.mocked(api.post).mockResolvedValueOnce({ data: workspace })

    await renderAnalyzedPage({ statementFile: new File(['statement'], fileName, { type }) })

    expect(api.post).toHaveBeenCalledWith(
      '/financial/credit-cards/1/reconciliation/sessions',
      expect.objectContaining({
        sourceType,
        fileName,
        targetReferenceYear: 2026,
        targetReferenceMonth: 9
      })
    )
    expect(screen.getByText('Mercado no arquivo')).toBeInTheDocument()
  })

  it('retoma uma sessao OFX e identifica a origem correta na exportacao da previa', async () => {
    const sourcePreview = {
      ...preview,
      statement: { ...preview.statement, sourceType: 'NUBANK_OFX', fileName: 'fatura.ofx' }
    }
    const workspace = buildWorkspace({ sourcePreview })
    workspace.session = { ...workspace.session, sourceType: 'NUBANK_OFX', fileName: 'fatura.ofx' }
    const originalGet = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: workspace })
      }
      return originalGet(url)
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Mercado no arquivo')
    expect(screen.queryByText('Escolher arquivo')).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))

    expect(downloadCsvFile).toHaveBeenCalledWith(
      expect.stringContaining('previa-conciliacao-1-2026-09'),
      expect.stringContaining('OFX Nubank')
    )
    expect(vi.mocked(downloadCsvFile).mock.calls[0]?.[1]).toContain('fatura.ofx')
  })

  it('propõe uma descrição e categoria do histórico e salva a edição manual', async () => {
    const sourcePreview = {
      ...preview,
      items: preview.items.map(item => item.id === 'bank-pending'
        ? { ...item, historyOptions: [{ description: 'Feira semanal', categoryId: 7, categoryName: category.name, count: 2 }] }
        : item)
    }
    vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) })
    const user = await renderAnalyzedPage()
    const pending = within(screen.getByText('Pendente no arquivo').closest('section')!)
    const description = pending.getByRole('textbox', { name: 'Descrição a lançar' })
    expect(description).toHaveValue('Feira semanal')
    expect(pending.getByRole('combobox', { name: 'Categoria do lancamento' })).toHaveValue('7')
    expect(pending.getByText('Sugestão inicial · 2 usos')).toBeVisible()
    expect(pending.queryByText(/Última escolha/)).not.toBeInTheDocument()
    expect(pending.queryByText('Categoria anterior')).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)

    await user.clear(description)
    await user.type(description, 'Feira de domingo')
    await user.click(pending.getByRole('button', { name: 'Importar este item' }))
    expect(api.post).toHaveBeenCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
      expectedRevision: 1,
      selectedItems: [{ itemId: 'bank-pending', action: 'IMPORT', description: 'Feira de domingo', categoryId: 7 }]
    })
  })

  it('prioriza a última descrição conciliada com a categoria deste cartão e permite escolher outro par', async () => {
    const sourcePreview = {
      ...preview,
      items: preview.items.map(item => item.id === 'bank-pending'
        ? { ...item, suggestedDescription: 'Serviço de vídeo', historyOptions: [
          { description: 'Assinatura', categoryId: 7, categoryName: category.name, count: 1, lastConfirmedAt: '2026-08-15T12:00:00Z' },
          { description: 'Assinatura pessoal', categoryId: null, categoryName: null, count: 3, lastConfirmedAt: '2026-07-10T12:00:00Z' }
        ] }
        : item)
    }
    vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) })
    const user = await renderAnalyzedPage()
    const pending = within(screen.getByText('Pendente no arquivo').closest('section')!)
    const description = pending.getByRole('textbox', { name: 'Descrição a lançar' })
    const categoryField = pending.getByRole('combobox', { name: 'Categoria do lancamento' })
    expect(description).toHaveValue('Serviço de vídeo')
    expect(categoryField).toHaveValue('7')
    expect(pending.getByRole('button', { name: /Assinatura · Categoria de teste Última escolha · 1 uso/ }))
      .toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
    expect(vi.mocked(downloadCsvFile).mock.lastCall?.[1]).toContain(';Pendente no arquivo;Serviço de vídeo;Categoria de teste;')
    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    const side = within(getFileItem(fileRegion, 'bank-pending'))
    expect(side.getByText('Pendente no arquivo')).toBeVisible()
    expect(side.getByText('Serviço de vídeo · Categoria de teste')).toBeVisible()
    await user.click(side.getByRole('button', { name: 'Revisar lançamento' }))
    await user.click(side.getByRole('button', { name: /Assinatura pessoal · Sem categoria 3 usos/ }))
    expect(side.getByRole('textbox')).toHaveValue('Assinatura pessoal')
    expect(side.getByRole('button', { name: 'Importar este item' })).toBeDisabled()
    await user.selectOptions(side.getByRole('combobox'), '7')
    await user.click(side.getByRole('checkbox'))
    expect(side.getByRole('button', { name: 'Importar este item' })).toBeEnabled()
    expect(api.post).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Visualização detalhada' }))
    const detailedAgain = within(screen.getByText('Pendente no arquivo').closest('section')!)
    expect(detailedAgain.getByRole('textbox')).toHaveValue('Assinatura pessoal')
    await user.click(screen.getByRole('button', { name: 'Importar 1 selecionado(s)' }))
    expect(api.post).toHaveBeenCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
      expectedRevision: 1,
      selectedItems: [{ itemId: 'bank-pending', action: 'IMPORT', description: 'Assinatura pessoal', categoryId: 7 }]
    })
  })

  it('apresenta só as categorias quando o nome histórico é comum e preserva uma descrição editada', async () => {
    const extraCategory = { ...category, id: 8, name: 'Viagens' }
    const get = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation((url: string) => url === '/financial/categories'
      ? Promise.resolve({ data: [category, extraCategory] })
      : get(url))
    const sourcePreview = {
      ...preview,
      items: preview.items.map(item => item.id === 'bank-pending'
        ? { ...item, historyOptions: [
          { description: 'Café', categoryId: 7, categoryName: category.name, count: 1, lastConfirmedAt: '2026-08-18T12:00:00Z' },
          { description: 'Café', categoryId: 8, categoryName: extraCategory.name, count: 4, lastConfirmedAt: '2026-07-18T12:00:00Z' }
        ] }
        : item)
    }
    vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) })
    const user = await renderAnalyzedPage()
    const pending = within(screen.getByText('Pendente no arquivo').closest('section')!)
    const choices = within(pending.getByRole('group', { name: 'Categorias usadas para “Café” em faturas anteriores deste cartão' }))
    expect(choices.queryByRole('button', { name: /Café/ })).not.toBeInTheDocument()
    expect(choices.getByRole('button', { name: 'Categoria de teste Última escolha · 1 uso' })).toHaveAttribute('aria-pressed', 'true')
    const name = pending.getByRole('textbox')
    expect(name).toHaveValue('Café')
    await user.clear(name)
    await user.type(name, 'Café do aeroporto')
    await user.click(choices.getByRole('button', { name: 'Viagens 4 usos' }))
    expect(name).toHaveValue('Café do aeroporto')
    expect(pending.getByRole('combobox', { name: 'Categoria do lancamento' })).toHaveValue('8')
  })

  it.each(['ação em outro item', 'conflito de revisão'])(
    'recalcula somente campos intocados quando o histórico muda após %s',
    async (refresh) => {
      const first = { description: 'Despesa anterior', categoryId: 7, categoryName: category.name, count: 2 }
      const other = { description: 'Outra despesa', categoryId: null, categoryName: null, count: 1 }
      const affected = ['bank-market', 'bank-gas', 'bank-pending']
      const withHistory = (options: Array<typeof first | typeof other>, suggestedDescription?: string) => ({
        ...preview,
        items: preview.items.map(item => affected.includes(item.id) ? { ...item, historyOptions: options, suggestedDescription } : item)
      })
      const initial = buildWorkspace({ sourcePreview: withHistory([first]) })
      const updated = buildWorkspace({ sourcePreview: withHistory([other, first], 'Descrição recém-confirmada'), revision: 2 })
      vi.mocked(api.post).mockResolvedValueOnce({ data: initial })
      if (refresh === 'conflito de revisão') {
        vi.mocked(api.post).mockRejectedValueOnce({ response: { status: 409, data: { code: 'REVISION_CONFLICT' } } })
      } else {
        vi.mocked(api.post).mockResolvedValueOnce({ data: updated })
      }
      const user = await renderAnalyzedPage()
      const market = within(screen.getByText('Mercado no arquivo').closest('section')!)
      const gas = within(screen.getByText('Posto no arquivo').closest('section')!)
      const pending = within(screen.getByText('Pendente no arquivo').closest('section')!)
      const textbox = 'Descrição a lançar'
      const categoryLabel = 'Categoria do lancamento'
      expect(market.getByRole('textbox', { name: textbox })).toHaveValue(first.description)
      await user.clear(gas.getByRole('textbox', { name: textbox }))
      await user.type(gas.getByRole('textbox', { name: textbox }), 'Viagem')
      // The deliberate category choice finishes on the same value as the automatic default.
      await user.selectOptions(pending.getByRole('combobox', { name: categoryLabel }), '')
      await user.selectOptions(pending.getByRole('combobox', { name: categoryLabel }), '7')
      if (refresh === 'conflito de revisão') {
        vi.mocked(api.get).mockResolvedValueOnce({ data: updated })
      }
      const anotherItem = within(screen.getByText('Assinatura ambigua B no arquivo').closest('section')!)
      await user.click(anotherItem.getByRole('button', { name: 'Ignorar' }))
      await market.findByRole('button', { name: /Outra despesa · Sem categoria/ })
      expect(market.getByRole('textbox', { name: textbox })).toHaveValue('Descrição recém-confirmada')
      expect(market.getByRole('combobox', { name: categoryLabel })).toHaveValue('')
      expect(gas.getByRole('textbox', { name: textbox })).toHaveValue('Viagem')
      expect(gas.getByRole('combobox', { name: categoryLabel })).toHaveValue('')
      expect(pending.getByRole('textbox', { name: textbox })).toHaveValue('Descrição recém-confirmada')
      expect(pending.getByRole('combobox', { name: categoryLabel })).toHaveValue('7')
      await user.click(pending.getByRole('button', { name: 'Importar este item' }))
      expect(api.post).toHaveBeenCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
        expectedRevision: 2,
        selectedItems: [{ itemId: 'bank-pending', action: 'IMPORT', description: 'Descrição recém-confirmada', categoryId: 7 }]
      })
    }
  )

  it('bloqueia a categoria histórica indisponível no item e no lote e exporta os campos atuais', async () => {
    const sourcePreview = {
      ...preview,
      items: preview.items.map(item => item.id === 'bank-pending'
        ? { ...item, historyOptions: [{ description: 'Viagem', categoryId: 999, categoryName: 'Antiga', count: 1 }] }
        : item)
    }
    vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) })
    const user = await renderAnalyzedPage()
    const pending = within(screen.getByText('Pendente no arquivo').closest('section')!)
    const categoryField = pending.getByRole('combobox', { name: 'Categoria do lancamento' })
    expect(categoryField).toHaveValue('')
    expect(pending.getByRole('button', { name: 'Importar este item' })).toBeDisabled()
    await user.click(pending.getByRole('checkbox'))
    const batch = screen.getByRole('button', { name: 'Importar 1 selecionado(s)' })
    expect(batch).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
    expect(vi.mocked(downloadCsvFile).mock.lastCall?.[1]).toContain(';Pendente no arquivo;Viagem;;')

    await user.selectOptions(categoryField, '7')
    expect(batch).toBeEnabled()
    await user.clear(pending.getByRole('textbox', { name: 'Descrição a lançar' }))
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
    expect(vi.mocked(downloadCsvFile).mock.lastCall?.[1]).toContain(';Pendente no arquivo;;Categoria de teste;')
    expect(batch).toBeDisabled()
  })

  it.each([false, true])('destaca a contraparte histórica nas duas vistas e mantém a confirmação manual (histórico compartilhado %s)', async shared => {
    const reason = 'Descrição confirmada em 6 de 7 conciliações (contas e cartões).'
    const label = shared ? reason : 'Sugerido por faturas anteriores'
    const prefix = shared ? 'Sugerido pelo histórico' : label
    const sourcePreview = {
      ...preview,
      items: preview.items.map(item => item.id === 'bank-ambiguous-a'
        ? { ...item, historySuggestedMatchKey: 'transaction:505', ...(shared && {
            suggestedDescription: 'Assinatura alternativa no Zenit', matchHistoryReason: reason, descriptionHistoryReason: reason
          }) }
        : item)
    }
    vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) })
    const user = await renderAnalyzedPage()
    const detailed = within(screen.getByText('Assinatura ambigua A no arquivo').closest('section')!)
    expect(detailed.getByText(label).parentElement)
      .toHaveTextContent('Assinatura alternativa no Zenit')
    const candidate = detailed.getByRole('option', { name: new RegExp(prefix + ' · Assinatura alternativa') })
    expect(candidate.closest('select')).toHaveValue('')
    expect(detailed.getByText('Assinatura ambigua no Zenit', { exact: true })).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    const zenitRegion = screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' })
    await user.click(getFileSelectionButton(fileRegion, 'bank-ambiguous-a', /Assinatura ambigua A/))
    const suggestedRow = within(getZenitItem(zenitRegion, 'transaction:505'))
    expect(suggestedRow.getByText(label)).toBeVisible()
    expect(suggestedRow.getByRole('button')).toHaveAttribute('aria-pressed', 'false')
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('oferece lancamento individual para credito sem inclui-lo na selecao em massa', async () => {
    const user = userEvent.setup()
    const creditItem = {
      ...previewItem({
        id: 'bank-credit',
        sequence: 1,
        description: 'Estorno recebido',
        amount: '40.00',
        status: 'PENDING'
      }),
      kind: 'CREDIT',
      direction: 'CREDIT',
      suggestedDescription: 'Devolução de compra',
      signedAmount: '-40.00',
      canImport: false,
      canImportAsCredit: true,
      nonImportableReason: 'Credito ainda nao lancado'
    }
    const creditPreview = {
      ...preview,
      items: [creditItem],
      summary: {
        ...preview.summary,
        totalItems: 1,
        pendingCount: 1,
        importableCount: 0,
        importableAmount: '0'
      }
    }
    const creditWorkspace = buildWorkspace({ sourcePreview: creditPreview })

    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions') {
        return Promise.resolve({ data: creditWorkspace })
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    render(<CreditCardReconciliationPage />)
    await screen.findByText('Escolher arquivo')
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await waitFor(() => expect(fileInput).toBeEnabled())
    await user.upload(fileInput, new File(['date,description,amount'], 'fatura.csv', {
      type: 'text/csv'
    }))
    await user.click(screen.getByRole('button', { name: 'Analisar fatura' }))

    expect(await screen.findByText('Crédito não lançado')).toBeInTheDocument()
    expect(screen.getByRole('checkbox')).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Lançar como crédito' }))
    expect(
      screen.getByRole('dialog', { name: 'Lançar crédito da conciliação' })
    ).toBeInTheDocument()
    expect(document.getElementById('credit-card-credit-amount')).toBeDisabled()
    expect(document.getElementById('credit-card-credit-date')).toBeDisabled()
    const dialog = within(screen.getByRole('dialog', { name: 'Lançar crédito da conciliação' }))
    const description = dialog.getByRole('textbox', { name: 'Descrição' })
    expect(description).toHaveValue('Devolução de compra')
    await user.clear(description)
    await user.type(description, 'Crédito revisado')
    await user.click(dialog.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Lançar como crédito' }))
    expect(screen.getByRole('textbox', { name: 'Descrição' })).toHaveValue('Crédito revisado')
    await user.click(screen.getByRole('button', { name: 'Cashback' }))
    await user.click(screen.getByRole('button', { name: 'Adicionar crédito' }))
    expect(api.post).toHaveBeenCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
      expectedRevision: 1,
      selectedItems: [{ itemId: 'bank-credit', action: 'IMPORT_CREDIT', description: 'Crédito revisado', creditKind: 'CASHBACK' }]
    })
  })

  it('mantem a troca valida de arquivo e bloqueia nova escolha enquanto a previa esta pendente', async () => {
    const pendingReads: Array<{
      reader: {
        result: string | ArrayBuffer | null
        onload: ((event: ProgressEvent<FileReader>) => void) | null
      }
      file: File
    }> = []

    class ControlledFileReader {
      result: string | ArrayBuffer | null = null
      onload: ((event: ProgressEvent<FileReader>) => void) | null = null
      onerror: ((event: ProgressEvent<FileReader>) => void) | null = null

      readAsDataURL(file: File) {
        pendingReads.push({ reader: this, file })
      }
    }

    vi.stubGlobal('FileReader', ControlledFileReader)

    let resolvePreview: ((value: { data: typeof openWorkspace }) => void) | undefined
    let previewRequestBody: Record<string, unknown> | undefined
    vi.mocked(api.post).mockImplementation((url: string, body?: unknown) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions') {
        previewRequestBody = body as Record<string, unknown>
        return new Promise((resolve) => {
          resolvePreview = resolve
        })
      }

      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Escolher arquivo')
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await waitFor(() => expect(fileInput).toBeEnabled())
    const oldFile = new File(['old'], 'fatura-antiga.ofx', { type: 'application/x-ofx' })
    const currentFile = new File(['current'], 'fatura-atual.csv', { type: 'text/csv' })

    await user.upload(fileInput, oldFile)
    await user.upload(fileInput, currentFile)
    expect(pendingReads.map(({ file }) => file.name)).toEqual([
      'fatura-antiga.ofx',
      'fatura-atual.csv'
    ])

    await act(async () => {
      pendingReads[1]!.reader.result = 'data:text/csv;base64,Y3VycmVudA=='
      pendingReads[1]!.reader.onload?.({} as ProgressEvent<FileReader>)
    })
    await act(async () => {
      pendingReads[0]!.reader.result = 'data:application/x-ofx;base64,b2xk'
      pendingReads[0]!.reader.onload?.({} as ProgressEvent<FileReader>)
    })

    expect(screen.getByText('fatura-atual.csv')).toBeInTheDocument()
    const analyzeButton = screen.getByRole('button', { name: 'Analisar fatura' })
    await waitFor(() => expect(analyzeButton).toBeEnabled())
    await user.click(analyzeButton)

    await waitFor(() => expect(fileInput).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Analisando' })).toBeDisabled()
    expect(previewRequestBody).toMatchObject({
      sourceType: 'NUBANK_CSV',
      fileName: 'fatura-atual.csv',
      fileBase64: 'data:text/csv;base64,Y3VycmVudA=='
    })

    await act(async () => {
      resolvePreview?.({ data: openWorkspace })
    })
    await screen.findByText('Mercado no arquivo')
    await waitFor(() => expect(fileInput).not.toBeInTheDocument())
    expect(
      screen.getByRole('region', { name: 'Resumo da fatura em conciliação' })
    ).toBeInTheDocument()
  })

  it('invalida a sessao atrasada quando a referencia automatica passa a estar paga', async () => {
    const now = new Date()
    const currentReferenceYear = now.getFullYear()
    const currentReferenceMonth = now.getMonth() + 1
    const previousReference = new Date(currentReferenceYear, currentReferenceMonth - 2, 1)
    const previousReferenceYear = previousReference.getFullYear()
    const previousReferenceMonth = previousReference.getMonth() + 1
    const currentKey = `${currentReferenceYear}-${String(currentReferenceMonth).padStart(2, '0')}`
    const previousKey = `${previousReferenceYear}-${String(previousReferenceMonth).padStart(2, '0')}`
    const cardWithCycle = {
      ...card,
      statementClosingDay: 31,
      statementDueDay: 31
    }
    const paidCurrentInvoice = {
      ...invoice,
      id: 201,
      referenceYear: currentReferenceYear,
      referenceMonth: currentReferenceMonth,
      status: 'PAID'
    }
    const fallbackInvoice = {
      ...invoice,
      id: 202,
      referenceYear: previousReferenceYear,
      referenceMonth: previousReferenceMonth,
      status: 'CLOSED'
    }
    const stalePreview = {
      ...preview,
      statement: {
        ...preview.statement,
        fileName: 'arquivo-da-referencia-removida.csv',
        referenceYear: currentReferenceYear,
        referenceMonth: currentReferenceMonth
      },
      items: [
        {
          ...previewItems[0],
          id: 'stale-paid-item',
          sourceDescription: 'Item da referencia paga removida'
        }
      ],
      summary: {
        ...preview.summary,
        totalItems: 1,
        similarCount: 1,
        pendingCount: 0,
        importableCount: 1
      }
    }
    const staleWorkspace = buildWorkspace({
      sourcePreview: stalePreview,
      referenceMonth: currentReferenceMonth
    })
    staleWorkspace.session.referenceYear = currentReferenceYear
    staleWorkspace.session.fileName = 'arquivo-da-referencia-removida.csv'

    let resolveInvoices!: (value: { data: Array<typeof paidCurrentInvoice> }) => void
    const invoicesRequest = new Promise<{ data: Array<typeof paidCurrentInvoice> }>((resolve) => {
      resolveInvoices = resolve
    })
    let resolveStaleSession!: (value: { data: typeof staleWorkspace }) => void
    const staleSessionRequest = new Promise<{ data: typeof staleWorkspace }>((resolve) => {
      resolveStaleSession = resolve
    })
    let resolveFallbackSession!: (value: {
      data: { session: null; preview: null; progress: null; events: never[] }
    }) => void
    const fallbackSessionRequest = new Promise<{
      data: { session: null; preview: null; progress: null; events: never[] }
    }>((resolve) => {
      resolveFallbackSession = resolve
    })
    const staleSessionUrl = `/financial/credit-cards/1/reconciliation/sessions/${currentReferenceYear}/${currentReferenceMonth}`
    const fallbackSessionUrl = `/financial/credit-cards/1/reconciliation/sessions/${previousReferenceYear}/${previousReferenceMonth}`

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [cardWithCycle] })
      if (url === '/financial/credit-cards/1/invoices') return invoicesRequest
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === staleSessionUrl) return staleSessionRequest
      if (url === fallbackSessionUrl) return fallbackSessionRequest
      if (url === '/financial/credit-card-invoices/202') {
        return Promise.resolve({ data: { ...fallbackInvoice, transactions: [] } })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    render(<CreditCardReconciliationPage />)
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(staleSessionUrl))

    await act(async () => {
      resolveInvoices({ data: [paidCurrentInvoice, fallbackInvoice] })
    })

    const targetInvoiceSelect = screen.getByRole('combobox')
    await waitFor(() => expect(targetInvoiceSelect).toHaveValue(previousKey))
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(fallbackSessionUrl))
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeDisabled()

    await act(async () => {
      resolveStaleSession({ data: staleWorkspace })
    })
    expect(screen.queryByText('Item da referencia paga removida')).not.toBeInTheDocument()
    expect(fileInput).toBeDisabled()

    await act(async () => {
      resolveFallbackSession({
        data: { session: null, preview: null, progress: null, events: [] }
      })
    })
    await waitFor(() => expect(fileInput).toBeEnabled())
    expect(targetInvoiceSelect).toHaveValue(previousKey)
    expect(targetInvoiceSelect).not.toHaveValue(currentKey)
    expect(screen.queryByText('Item da referencia paga removida')).not.toBeInTheDocument()
  })

  it('mantem o modo detalhado como padrao e preserva o foco ao alternar as visualizacoes', async () => {
    const user = await renderAnalyzedPage()

    expect(screen.getAllByText('Na fatura do banco')).not.toHaveLength(0)
    expect(screen.getAllByText('No Zenit')).not.toHaveLength(0)
    expect(
      screen.queryByRole('region', { name: 'Lançamentos da fatura no Zenit' })
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))

    const zenitRegion = screen.getByRole('region', {
      name: 'Lançamentos da fatura no Zenit'
    })
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    expectRegionToHaveOwnScroll(zenitRegion)
    expectRegionToHaveOwnScroll(fileRegion)
    expect(
      fileRegion.compareDocumentPosition(zenitRegion) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    const marketFileButton = getFileSelectionButton(
      fileRegion,
      'bank-market',
      /Mercado no arquivo/
    )
    await user.click(marketFileButton)
    expect(marketFileButton).toHaveAttribute('aria-pressed', 'true')
    expect(getZenitItem(zenitRegion, 'transaction:501')).toHaveAttribute(
      'data-reconciliation-highlighted',
      'true'
    )

    await user.click(screen.getByRole('button', { name: 'Visualização detalhada' }))
    expect(screen.getAllByText('Na fatura do banco')).not.toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))

    const restoredZenitRegion = screen.getByRole('region', {
      name: 'Lançamentos da fatura no Zenit'
    })
    const restoredFileRegion = screen.getByRole('region', {
      name: 'Itens do arquivo da fatura'
    })
    expect(
      getFileSelectionButton(restoredFileRegion, 'bank-market', /Mercado no arquivo/)
    ).toHaveAttribute('aria-pressed', 'true')
    expect(getZenitItem(restoredZenitRegion, 'transaction:501')).toHaveAttribute(
      'data-reconciliation-highlighted',
      'true'
    )

    scrollIntoViewMock.mockReset()
    await user.click(screen.getByRole('button', { name: 'Resumo da conferência de valores' }))
    expect(screen.getByRole('heading', { name: 'Conferência dos valores' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))

    const summaryRestoredZenitRegion = screen.getByRole('region', {
      name: 'Lançamentos da fatura no Zenit'
    })
    const summaryRestoredFileRegion = screen.getByRole('region', {
      name: 'Itens do arquivo da fatura'
    })
    expect(
      getFileSelectionButton(summaryRestoredFileRegion, 'bank-market', /Mercado no arquivo/)
    ).toHaveAttribute('aria-pressed', 'true')
    expect(getZenitItem(summaryRestoredZenitRegion, 'transaction:501')).toHaveAttribute(
      'data-reconciliation-highlighted',
      'true'
    )
    await waitFor(() => expect(scrollIntoViewMock).toHaveBeenCalled())
  }, 10_000)

  it('mantem o painel mobile no Zenit enquanto o detalhe carrega e destaca ao concluir', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query === '(max-width: 1023px)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false)
      }))
    )

    let resolveTargetInvoiceDetail:
      | ((value: { data: typeof targetInvoiceDetail }) => void)
      | undefined
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') {
        return Promise.resolve({ data: [card] })
      }

      if (url === '/financial/credit-cards/1/invoices') {
        return Promise.resolve({ data: [invoice] })
      }

      if (url === '/financial/categories') {
        return Promise.resolve({ data: [category] })
      }

      if (url === '/financial/credit-card-invoices/101') {
        return new Promise((resolve) => {
          resolveTargetInvoiceDetail = resolve
        })
      }

      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    const user = await renderAnalyzedPage()
    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))

    const panelTabs = screen.getByRole('group', { name: 'Painel da comparação' })
    const fileTab = within(panelTabs).getByRole('button', { name: 'Fatura' })
    const zenitTab = within(panelTabs).getByRole('button', { name: 'Zenit' })
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })

    expect(fileTab).toHaveAttribute('aria-pressed', 'true')
    await user.click(
      getFileSelectionButton(fileRegion, 'bank-market', /Mercado no arquivo/)
    )

    expect(zenitTab).toHaveAttribute('aria-pressed', 'true')
    expect(fileTab).toHaveAttribute('aria-pressed', 'false')
    expect(
      screen.getByLabelText('Carregando lançamentos do Zenit')
    ).toBeInTheDocument()
    const comparisonStatus = screen.getByRole('status')
    expect(comparisonStatus).toHaveTextContent(
      'Carregando os lançamentos do Zenit para localizar a correspondência.'
    )
    expect(comparisonStatus).not.toHaveTextContent(
      'Nenhuma correspondência foi encontrada no Zenit para este item.'
    )

    await act(async () => {
      resolveTargetInvoiceDetail?.({ data: targetInvoiceDetail })
    })

    const zenitRegion = screen.getByRole('region', {
      name: 'Lançamentos da fatura no Zenit'
    })
    await waitFor(() =>
      expect(getZenitItem(zenitRegion, 'transaction:501')).toHaveAttribute(
        'data-reconciliation-highlighted',
        'true'
      )
    )
    expect(zenitTab).toHaveAttribute('aria-pressed', 'true')
    expect(comparisonStatus).not.toHaveTextContent(
      'Nenhuma correspondência foi encontrada no Zenit para este item.'
    )
  })

  it('mantem os lancamentos Zenit fora da sequencia normal de Tab', async () => {
    const { zenitRegion } = await openSideBySideView()
    const zenitItems = Array.from(
      zenitRegion.querySelectorAll('[data-reconciliation-transaction-key]')
    )

    expect(zenitItems.length).toBeGreaterThan(0)
    zenitItems.forEach((item) => {
      expect(item).toHaveAttribute('tabindex', '-1')
    })
  })

  it('mantem selecao unica, move o destaque e nao altera os itens marcados para importar', async () => {
    const { user, zenitRegion, fileRegion } = await openSideBySideView()
    const marketItem = getFileItem(fileRegion, 'bank-market')
    const pendingItem = getFileItem(fileRegion, 'bank-pending')
    const marketButton = getFileSelectionButton(
      fileRegion,
      'bank-market',
      /Mercado no arquivo/
    )
    const gasButton = getFileSelectionButton(fileRegion, 'bank-gas', /Posto no arquivo/)
    const unmatchedButton = getFileSelectionButton(
      fileRegion,
      'bank-pending',
      /Pendente no arquivo/
    )
    const marketZenitItem = getZenitItem(zenitRegion, 'transaction:501')
    const gasZenitItem = getZenitItem(zenitRegion, 'transaction:502')
    const marketImportCheckbox = within(marketItem).getByRole('checkbox')
    const pendingImportCheckbox = within(pendingItem).getByRole('checkbox')

    expect(within(zenitRegion).getAllByRole('button')).toHaveLength(7)
    expect(marketImportCheckbox).not.toBeChecked()
    expect(pendingImportCheckbox).not.toBeChecked()

    await user.click(marketButton)

    expect(marketButton).toHaveAttribute('aria-pressed', 'true')
    expect(marketZenitItem).toHaveAttribute('data-reconciliation-highlighted', 'true')
    await waitFor(() => expect(scrollIntoViewMock).toHaveBeenCalled())
    expect(scrollIntoViewMock.mock.contexts).toContain(marketZenitItem)
    expect(marketImportCheckbox).not.toBeChecked()
    expect(pendingImportCheckbox).not.toBeChecked()

    scrollIntoViewMock.mockClear()
    await user.click(gasButton)

    expect(marketButton).toHaveAttribute('aria-pressed', 'false')
    expect(gasButton).toHaveAttribute('aria-pressed', 'true')
    expect(marketZenitItem).toHaveAttribute('data-reconciliation-highlighted', 'false')
    expect(gasZenitItem).toHaveAttribute('data-reconciliation-highlighted', 'true')
    await waitFor(() => expect(scrollIntoViewMock.mock.contexts).toContain(gasZenitItem))

    await user.click(unmatchedButton)

    expect(gasButton).toHaveAttribute('aria-pressed', 'false')
    expect(unmatchedButton).toHaveAttribute('aria-pressed', 'true')
    expect(
      zenitRegion.querySelectorAll('[data-reconciliation-highlighted="true"]')
    ).toHaveLength(0)
    expect(marketImportCheckbox).not.toBeChecked()
    expect(pendingImportCheckbox).not.toBeChecked()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('marca e desmarca todos os itens importaveis independentemente do filtro', async () => {
    const user = await renderAnalyzedPage()

    expect(screen.getByRole('button', { name: 'Importar 0 selecionado(s)' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Similares (5)' }))
    expect(screen.queryByText('Pendente no arquivo')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Marcar tudo' }))

    expect(screen.getByRole('button', { name: 'Importar 6 selecionado(s)' })).toBeEnabled()
    screen.getAllByRole('checkbox').forEach((checkbox) => expect(checkbox).toBeChecked())

    await user.click(screen.getByRole('button', { name: 'Desmarcar tudo' }))

    expect(screen.getByRole('button', { name: 'Importar 0 selecionado(s)' })).toBeDisabled()
    screen.getAllByRole('checkbox').forEach((checkbox) => expect(checkbox).not.toBeChecked())

    await user.click(screen.getByRole('button', { name: 'Todos (6)' }))
    const pendingCard = screen.getByText('Pendente no arquivo').closest('section') as HTMLElement
    expect(within(pendingCard).getByRole('checkbox')).not.toBeChecked()
  })

  it('destaca todas as correspondencias ambiguas e reconhece fixa projetada', async () => {
    const { user, zenitRegion, fileRegion } = await openSideBySideView()
    const ambiguousButton = getFileSelectionButton(
      fileRegion,
      'bank-ambiguous-a',
      /Assinatura ambigua A no arquivo/
    )
    const ambiguousZenitItem = getZenitItem(zenitRegion, 'transaction:503')
    const alternativeZenitItem = getZenitItem(zenitRegion, 'transaction:505')

    await user.click(ambiguousButton)

    expect(ambiguousButton).toHaveAttribute('aria-pressed', 'true')
    expect(ambiguousZenitItem).toHaveAttribute(
      'data-reconciliation-highlighted',
      'true'
    )
    expect(alternativeZenitItem).toHaveAttribute(
      'data-reconciliation-highlighted',
      'true'
    )
    expect(
      screen.getAllByText(/mais de uma correspond.ncia|m.ltiplas correspond.ncias/i)
    ).not.toHaveLength(0)

    scrollIntoViewMock.mockClear()
    const fixedButton = getFileSelectionButton(
      fileRegion,
      'bank-fixed',
      /Netflix no arquivo/
    )
    await user.click(fixedButton)

    const fixedZenitItem = getZenitItem(
      zenitRegion,
      'projected-fixed:77:77:2026-09'
    )
    const futureFixedZenitItem = getZenitItem(
      zenitRegion,
      'projected-fixed:77:77:2026-10'
    )
    expect(ambiguousButton).toHaveAttribute('aria-pressed', 'false')
    expect(fixedButton).toHaveAttribute('aria-pressed', 'true')
    expect(ambiguousZenitItem).toHaveAttribute(
      'data-reconciliation-highlighted',
      'false'
    )
    expect(alternativeZenitItem).toHaveAttribute(
      'data-reconciliation-highlighted',
      'false'
    )
    expect(fixedZenitItem).toHaveAttribute('data-reconciliation-highlighted', 'true')
    expect(futureFixedZenitItem).toHaveAttribute(
      'data-reconciliation-highlighted',
      'false'
    )
    await waitFor(() =>
      expect(scrollIntoViewMock.mock.contexts).toContain(fixedZenitItem)
    )
  })

  it('atualiza as faturas e preserva a referencia apos commit sem reenviar o arquivo', async () => {
    const invoiceListResponses = [
      [invoice, previousInvoice],
      [invoice, previousInvoice]
    ]
    const previousPreview = {
      ...preview,
      statement: {
        ...preview.statement,
        dueDate: previousInvoice.dueDate,
        referenceMonth: previousInvoice.referenceMonth
      }
    }
    const previousWorkspace = buildWorkspace({
      sourcePreview: previousPreview,
      referenceMonth: 8
    })
    const importedWorkspace = {
      ...buildWorkspace({
        sourcePreview: previousPreview,
        referenceMonth: 8,
        revision: 2,
        resolutions: { 'bank-pending': 'IMPORTED' }
      }),
      commitResult: {
        statement: previousPreview.statement,
        summary: {
          selectedCount: 1,
          createdCount: 1,
          linkedFixedCount: 0,
          skippedDuplicateCount: 0,
          skippedNotImportableCount: 0,
          failedCount: 0
        },
        results: [
          {
            itemId: 'bank-pending',
            status: 'CREATED',
            message: 'Lancamento criado',
            createdTransactionIds: [901]
          }
        ]
      }
    }
    let committed = false

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') {
        return Promise.resolve({ data: invoiceListResponses.shift() || [invoice, previousInvoice] })
      }
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-card-invoices/102') {
        return Promise.resolve({ data: previousTargetInvoiceDetail })
      }
      if (url.startsWith('/financial/credit-cards/1/reconciliation/sessions/2026/')) {
        if (url.endsWith('/8') && committed) {
          return Promise.resolve({ data: importedWorkspace })
        }
        return Promise.resolve({
          data: { session: null, preview: null, progress: null, events: [] }
        })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions') {
        return Promise.resolve({ data: previousWorkspace })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/302/commit') {
        committed = true
        return Promise.resolve({ data: importedWorkspace })
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = await renderAnalyzedPage({ targetInvoiceKey: '2026-08' })
    const summary = screen.getByRole('region', { name: 'Resumo da fatura em conciliação' })
    const pendingCard = screen.getByText('Pendente no arquivo').closest('section')

    await user.click(
      within(pendingCard as HTMLElement).getByRole('button', { name: 'Importar este item' })
    )

    await waitFor(() => expect(within(summary).getByText('08/2026')).toBeInTheDocument())
    expect(screen.queryByRole('option', { name: /08\/2026/ })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(
        vi.mocked(api.get).mock.calls.filter(
          ([url]) => url === '/financial/credit-cards/1/invoices'
        )
      ).toHaveLength(2)
    })

    const commitCall = vi.mocked(api.post).mock.calls.find(
      ([url]) => url === '/financial/credit-cards/1/reconciliation/sessions/302/commit'
    )
    expect(commitCall?.[1]).toEqual({
      expectedRevision: 1,
      selectedItems: [
        expect.objectContaining({ itemId: 'bank-pending', action: 'IMPORT' })
      ]
    })
    expect(commitCall?.[1]).not.toHaveProperty('fileBase64')
    expect(await screen.findByText('Importado')).toBeInTheDocument()
    expect(addToastMock).toHaveBeenCalledWith('Lancamento criado', 'success')
    expect(
      vi.mocked(api.get).mock.calls.filter(
        ([url]) => url === '/financial/credit-cards/1/reconciliation/sessions/2026/8'
      )
    ).toHaveLength(1)
  })

  it.each([
    ['FAILED', 'Falha ao criar o lancamento'],
    ['SKIPPED_DUPLICATE', 'Duplicidade encontrada; revise a correspondencia']
  ] as const)(
    'mantem item pendente e mostra o resultado real quando o commit retorna %s',
    async (resultStatus, resultMessage) => {
      const resultWorkspace = {
        ...buildWorkspace({ revision: 2 }),
        commitResult: {
          statement: preview.statement,
          summary: {
            selectedCount: 1,
            createdCount: 0,
            linkedFixedCount: 0,
            skippedDuplicateCount: resultStatus === 'SKIPPED_DUPLICATE' ? 1 : 0,
            skippedNotImportableCount: 0,
            failedCount: resultStatus === 'FAILED' ? 1 : 0
          },
          results: [
            {
              itemId: 'bank-pending',
              status: resultStatus,
              message: resultMessage,
              createdTransactionIds: []
            }
          ]
        }
      }
      vi.mocked(api.post).mockImplementation((url: string) => {
        if (url === '/financial/credit-cards/1/reconciliation/sessions') {
          return Promise.resolve({ data: openWorkspace })
        }
        if (url === '/financial/credit-cards/1/reconciliation/sessions/301/commit') {
          return Promise.resolve({ data: resultWorkspace })
        }
        return Promise.reject(new Error(`Unexpected POST request: ${url}`))
      })

      const user = await renderAnalyzedPage()
      const pendingCard = screen.getByText('Pendente no arquivo').closest('section') as HTMLElement
      await user.click(
        within(pendingCard).getByRole('button', { name: 'Importar este item' })
      )

      await waitFor(() => expect(addToastMock).toHaveBeenCalledWith(resultMessage, 'error'))
      expect(addToastMock).not.toHaveBeenCalledWith(
        expect.stringMatching(/importado|criado e andamento salvo/i),
        'success'
      )
      const resultRegion = await screen.findByRole('region', {
        name: 'Resultado do ultimo processamento'
      })
      expect(within(resultRegion).getByText(resultMessage)).toBeInTheDocument()
      expect(within(pendingCard).getByRole('checkbox')).not.toBeChecked()
    }
  )

  it('avisa quando um servidor anterior salva somente o vínculo e oferece a remoção', async () => {
    const resultMessage = 'A alias desta fixa ja estava mapeada'
    const linkedWorkspace = {
      ...buildWorkspace({
        revision: 2,
        resolutions: { 'bank-fixed': 'LINKED_FIXED' }
      }),
      commitResult: {
        statement: preview.statement,
        summary: {
          selectedCount: 1,
          createdCount: 0,
          linkedFixedCount: 0,
          skippedDuplicateCount: 1,
          skippedNotImportableCount: 0,
          failedCount: 0
        },
        results: [
          {
            itemId: 'bank-fixed',
            status: 'SKIPPED_DUPLICATE',
            message: resultMessage,
            createdTransactionIds: []
          }
        ]
      }
    }
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions') {
        return Promise.resolve({ data: openWorkspace })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/301/commit') {
        return Promise.resolve({ data: linkedWorkspace })
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = await renderAnalyzedPage()
    const fixedCard = screen.getByText('Netflix no arquivo').closest('section') as HTMLElement
    await user.click(within(fixedCard).getByRole('button', { name: /Vincular e lançar R\$\s*39,90/ }))

    await waitFor(() => expect(addToastMock).toHaveBeenCalledWith(expect.stringContaining('aplicação do valor do extrato ainda está pendente'), 'error'))
    expect(await screen.findByText('Fixa vinculada')).toBeInTheDocument()
    expect(within(fixedCard).getByRole('button', { name: 'Remover vínculo' })).toBeEnabled()
    expect(within(fixedCard).queryByRole('button', { name: /Vincular e lançar/ })).not.toBeInTheDocument()
    const resultRegion = screen.getByRole('region', {
      name: 'Resultado do ultimo processamento'
    })
    expect(within(resultRegion).getByText('Fixa ja vinculada')).toBeInTheDocument()
    expect(within(resultRegion).getByText(resultMessage)).toBeInTheDocument()
  })

  it('retoma automaticamente o andamento salvo da referencia sem novo upload', async () => {
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: openWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    render(<CreditCardReconciliationPage />)

    expect(await screen.findByText('Mercado no arquivo')).toBeInTheDocument()
    expect(screen.getByText('Em andamento')).toBeInTheDocument()
    const summary = screen.getByRole('region', { name: 'Resumo da fatura em conciliação' })
    expect(within(summary).getByText('09/2026')).toBeInTheDocument()
    expect(within(summary).getByText('R$ 364,70')).toBeInTheDocument()
    expect(screen.queryByText('Escolher arquivo')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Fatura no Cash' })).not.toBeInTheDocument()
    expect(screen.queryByText('Correspondencias encontradas')).not.toBeInTheDocument()
    expect(screen.queryByText(/similar\(es\)/)).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('exibe o resumo deterministico e consulta a IA somente sob demanda', async () => {
    const analyzedWorkspace = buildWorkspace({ revision: 1 })
    const ignoredWorkspace = buildWorkspace({
      revision: 2,
      resolutions: { 'bank-pending': 'IGNORED' }
    })
    const analysisEndpoint =
      '/financial/credit-cards/1/reconciliation/sessions/301/value-analysis'

    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards/1/reconciliation/sessions') {
        return Promise.resolve({ data: analyzedWorkspace })
      }
      if (url === analysisEndpoint) {
        return Promise.resolve({
          data: {
            sessionId: 301,
            revision: 1,
            generatedAt: '2026-09-10T15:00:00.000Z',
            analysis: {
              headline: 'Diferença requer revisão',
              summary: 'Há itens ausentes, excedentes e correspondências ambíguas.',
              findings: ['O pagamento não participa do total de compras.'],
              model: 'gpt-4o-mini'
            }
          }
        })
      }
      if (url.endsWith('/items/bank-pending/decision')) {
        return Promise.resolve({ data: ignoredWorkspace })
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })
    vi.stubGlobal('scrollTo', vi.fn())

    const user = await renderAnalyzedPage()
    const compactSummary = screen.getByRole('region', {
      name: 'Resumo da fatura em conciliação'
    })

    expect(within(compactSummary).getByText('R$ 364,70')).toBeInTheDocument()
    expect(within(compactSummary).getByText('R$ 380,70')).toBeInTheDocument()
    expect(within(compactSummary).getByText('R$ 16,00')).toBeInTheDocument()
    expect(within(compactSummary).getByText('Diferença não explicada')).toBeInTheDocument()
    expect(vi.mocked(api.post).mock.calls.some(([url]) => url === analysisEndpoint)).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Resumo da conferência de valores' }))

    expect(screen.getByRole('heading', { name: 'Conferência dos valores' })).toBeInTheDocument()
    expect(screen.queryByText('Mercado no arquivo')).not.toBeInTheDocument()
    expect(screen.getByText('A IA não foi consultada. Os cálculos acima independem dela.'))
      .toBeInTheDocument()
    expect(vi.mocked(api.post).mock.calls.some(([url]) => url === analysisEndpoint)).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Solicitar parecer da IA' }))

    await screen.findByText('Diferença requer revisão')
    expect(api.post).toHaveBeenCalledWith(analysisEndpoint, { expectedRevision: 1 })
    expect(screen.getByText('Há itens ausentes, excedentes e correspondências ambíguas.'))
      .toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Visualização detalhada' }))
    const pendingCard = screen.getByText('Pendente no arquivo').closest('section') as HTMLElement
    await user.click(within(pendingCard).getByRole('button', { name: 'Ignorar' }))
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision',
        { expectedRevision: 1, decision: 'IGNORE' }
      )
    })

    await user.click(screen.getByRole('button', { name: 'Resumo da conferência de valores' }))
    expect(screen.queryByText('Diferença requer revisão')).not.toBeInTheDocument()
    expect(screen.getByText('A IA não foi consultada. Os cálculos acima independem dela.'))
      .toBeInTheDocument()
  })

  describe('atualização da fatura em andamento', () => {
    const url = '/financial/credit-cards/1/reconciliation/sessions/301/refresh'
    const refresh = { name: 'Atualizar fatura' }
    const confirm = { name: 'Confirmar atualização' }
    const row = { id: 'bank-market', date: '2026-09-02', description: 'Compra no mercado', direction: 'DEBIT', amount: '100.00' }
    const comparison = {
      previewToken: 'b'.repeat(64), unchanged: false, previousTotal: '364.70', total: '417.45',
      summary: { preservedCount: 2, unchangedCount: 2, addedCount: 1, changedCount: 2, removedCount: 1, ambiguousCount: 1 },
      changes: [
        { kind: 'ADDED', after: { ...row, id: 'new', description: 'Nova compra' } },
        { kind: 'CHANGED', before: { ...row, resolution: 'LINKED_FIXED' }, after: { ...row, amount: '102.75' } },
        { kind: 'REMOVED', before: { ...row, description: 'Compra ausente', resolution: 'IMPORTED' } },
        { kind: 'AMBIGUOUS', after: { ...row, description: 'Compra repetida', installmentNumber: 2, totalInstallments: 3, cardSuffix: '1234' } },
        { kind: 'CHANGED', reason: 'LINK_CHANGED', before: { ...row, description: 'Outro vínculo' }, after: row }
      ]
    }

    async function resume(sourceType = 'NUBANK_CSV') {
      const saved = buildWorkspace({ revision: 4 })
      saved.session.sourceType = sourceType
      saved.preview.statement = { ...preview.statement, sourceType }
      const get = vi.mocked(api.get).getMockImplementation()!
      vi.mocked(api.get).mockImplementation((url: string) => url.endsWith('/sessions/2026/9')
        ? Promise.resolve({ data: saved }) : get(url))
      const user = userEvent.setup({ applyAccept: false })
      render(<CreditCardReconciliationPage />)
      const button = await screen.findByRole('button', refresh)
      await waitFor(() => expect(button).toBeEnabled())
      await user.click(button)
      return user
    }

    const provisionalBill = { key: 'f'.repeat(64), dueDate: '2026-09-18', totalAmount: '417.45' }
    const movement = { key: 'a'.repeat(64), date: '2026-09-03', amount: '25.00', description: 'Compra nova', status: 'PENDING' }
    const bankData = {
      bankName: 'Nubank', maskedNumber: '•••• 1234',
      bills: [provisionalBill, { ...provisionalBill, key: 'b'.repeat(64), dueDate: '2026-10-18' }],
      unassigned: [
        movement,
        { ...movement, key: 'bank-market', description: 'Compra da provisória atual' },
        { ...movement, key: 'b'.repeat(64), description: 'Outra competência', assignedReference: '08/2026' }
      ]
    }

    function bankWorkspace(provisional = true, revision = 4) {
      const saved = buildWorkspace({ revision, sourcePreview: {
        ...preview,
        statement: { ...preview.statement, sourceType: 'OPEN_FINANCE', openFinance: provisional
          ? { provisional: true, unavailableCount: 1 } : { billKey: provisionalBill.key } },
        items: [
          { ...previewItems[0], openFinance: {} },
          { ...previewItems[5], openFinance: { unavailable: provisional } }
        ]
      } })
      saved.session.sourceType = 'OPEN_FINANCE'
      return saved
    }

    async function resumeBank(saved = bankWorkspace()) {
      const get = vi.mocked(api.get).getMockImplementation()!
      vi.mocked(api.get).mockImplementation((path: string) => {
        if (path.endsWith('/sessions/2026/9')) return Promise.resolve({ data: saved })
        if (path.endsWith('/accounts/1/bills')) return Promise.resolve({ data: bankData })
        return get(path)
      })
      const user = userEvent.setup()
      render(<CreditCardReconciliationPage />)
      await waitFor(() => expect(screen.getByRole('button', refresh)).toBeEnabled())
      return user
    }

    it('mantém compras indisponíveis visíveis e não permite importar ou vincular sem confirmação do banco', async () => {
      await resumeBank()
      expect(screen.getByText(/continuam no total parcial · 1/)).toBeVisible()
      const absent = within(screen.getByText(/O banco deixou de listar/).closest('section')!)
      expect(absent.getByRole('checkbox')).toBeDisabled()
      expect(absent.queryByRole('button', { name: 'Importar este item' })).not.toBeInTheDocument()
      expect(absent.queryByRole('combobox', { name: /Selecionar contraparte/ })).not.toBeInTheDocument()
      expect(api.post).not.toHaveBeenCalled()
    })

    it.each([true, false])('compara a provisória com seleção de compra adicional (%s) e só confirma com os mesmos dados', async selected => {
      const user = await resumeBank()
      const updated = bankWorkspace(true, 5)
      vi.mocked(api.post).mockResolvedValueOnce({ data: { ...comparison, unavailable: [row] } })
        .mockResolvedValueOnce({ data: updated })
      await user.click(screen.getByRole('button', refresh))
      const dialog = within(screen.getByRole('dialog', refresh))
      const next = await dialog.findByRole('checkbox', { name: /Compra nova/ })
      expect(next).not.toBeChecked()
      expect(dialog.getByRole('checkbox', { name: /Outra competência/ })).toBeDisabled()
      expect(dialog.queryByText('Compra da provisória atual')).not.toBeInTheDocument()
      const group = within(dialog.getByRole('group', { name: 'Compras sem fatura identificada' }))
      await user.click(group.getByRole('button', { name: 'Marcar tudo' }))
      expect(next).toBeChecked()
      expect(group.getByRole('checkbox', { name: /Outra competência/ })).not.toBeChecked()
      if (!selected) await user.click(group.getByRole('button', { name: 'Desmarcar tudo' }))
      expect(next).toHaveProperty('checked', selected)
      expect(api.post).not.toHaveBeenCalled()
      await user.click(dialog.getByRole('button', { name: 'Comparar' }))
      const payload = { sourceType: 'OPEN_FINANCE', expectedRevision: 4, provisionalItemKeys: selected ? [movement.key] : [] }
      expect(api.post).toHaveBeenCalledExactlyOnceWith(url, payload, { signal: expect.any(AbortSignal) })
      expect(await dialog.findByText(/continuam no total parcial até/)).toBeVisible()
      await user.click(dialog.getByRole('button', confirm))
      expect(api.post).toHaveBeenLastCalledWith(url, { ...payload, previewToken: comparison.previewToken }, { signal: expect.any(AbortSignal) })
      expect(screen.getByText('Provisória')).toBeVisible()
    })

    it('promove à definitiva apenas para o vencimento compatível e após confirmação explícita', async () => {
      const user = await resumeBank()
      const official = bankWorkspace(false, 5)
      vi.mocked(api.post).mockResolvedValueOnce({ data: comparison }).mockResolvedValueOnce({ data: official })
      await user.click(screen.getByRole('button', refresh))
      const dialog = within(screen.getByRole('dialog', refresh))
      const origin = await dialog.findByRole('combobox', { name: 'Origem da atualização' })
      expect(origin).toHaveValue('')
      expect(dialog.queryByRole('option', { name: /18\/10\/2026/ })).not.toBeInTheDocument()
      await user.click(dialog.getByRole('checkbox', { name: /Compra nova/ }))
      await user.selectOptions(origin, provisionalBill.key)
      expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument()
      await user.click(dialog.getByRole('button', { name: 'Comparar' }))
      const payload = { sourceType: 'OPEN_FINANCE', expectedRevision: 4, billKey: provisionalBill.key }
      expect(api.post).toHaveBeenCalledExactlyOnceWith(url, payload, { signal: expect.any(AbortSignal) })
      expect(await dialog.findByText(/outro identificador exige nova confirmação/)).toBeVisible()
      expect(dialog.getByText(/Da provisória para a fatura definitiva/)).toBeVisible()
      await user.click(dialog.getByRole('button', { name: 'Usar fatura definitiva' }))
      expect(api.post).toHaveBeenLastCalledWith(url, { ...payload, previewToken: comparison.previewToken }, { signal: expect.any(AbortSignal) })
      expect(screen.queryByText('Provisória')).not.toBeInTheDocument()
      expect(screen.getByText('Em andamento')).toBeVisible()
    })

    it('só transfere uma decisão compatível por solicitação expressa com o token do movimento', async () => {
      const saved = bankWorkspace(false)
      const previous = { reference: '08/2026', label: 'Compra vinculada', canTransfer: true, token: 'd'.repeat(64), blockImport: true }
      saved.preview.items[1].previousDecision = previous
      const user = await resumeBank(saved)
      const source = screen.getByText(/Compra vinculada em 08\/2026/)
      expect(source).toBeVisible()
      expect(within(source.closest('section')!).queryByRole('button', { name: 'Importar este item' })).not.toBeInTheDocument()
      expect(api.post).not.toHaveBeenCalled()
      vi.mocked(api.post).mockResolvedValueOnce({ data: bankWorkspace(false, 5) })
      await user.click(screen.getByRole('button', { name: 'Transferir decisão de 08/2026' }))
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision', {
        decision: 'TRANSFER_PREVIOUS', previousDecisionToken: previous.token, expectedRevision: 4
      })
      expect(screen.queryByRole('button', { name: 'Transferir decisão de 08/2026' })).not.toBeInTheDocument()
    })

    const previousChoices = {
      reference: '09/2026', label: 'Compras semelhantes', blockImport: true, canTransfer: true, allowDistinct: true,
      token: 'c'.repeat(64),
      choices: [{ token: 'a'.repeat(64), label: 'Café da manhã' }, { token: 'b'.repeat(64), label: 'Café da tarde' }]
    }

    it('impede vínculo duplicado nas duas visões enquanto a outra conciliação está ativa e permite ignorar', async () => {
      const saved = bankWorkspace(false)
      saved.preview.items[1].previousDecision = {
        reference: '08/2026', label: 'Compra em outra conciliação', canTransfer: false,
        blockImport: true, blockConfirmation: true, reason: 'Confira a fatura anterior.'
      }
      const user = await resumeBank(saved)
      const blocked = within(screen.getByText('Pendente no arquivo').closest('section')!)
      expect(blocked.getByText(/Confira a fatura anterior/)).toBeVisible()
      expect(blocked.queryByRole('combobox', { name: /Selecionar contraparte/ })).not.toBeInTheDocument()
      expect(blocked.getByRole('checkbox')).toBeDisabled()
      expect(blocked.getByRole('button', { name: 'Ignorar' })).toBeEnabled()
      await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
      await user.click(getFileSelectionButton(screen.getByRole('region', { name: 'Itens do Open Finance' }), 'bank-pending', /Pendente no arquivo/))
      const system = screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' })
      expect(within(getZenitItem(system, 'transaction:502')).getByRole('button')).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Confirmar correspondencia existente' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Ignorar item' })).toBeEnabled()
      expect(api.post).not.toHaveBeenCalled()
    })

    it('exige escolha explícita entre compras semelhantes e descarta a escolha na próxima revisão', async () => {
      const saved = bankWorkspace(false)
      saved.preview.items[1].previousDecision = previousChoices
      const user = await resumeBank(saved)
      const selector = { name: 'Lançamento da provisória' }
      const action = { name: 'Transferir decisão de 09/2026' }
      const list = screen.getByRole('combobox', selector)
      expect(list).toHaveValue('')
      expect(screen.getByRole('button', action)).toBeDisabled()
      await user.selectOptions(list, 'Café da tarde')
      expect(api.post).not.toHaveBeenCalled()
      const next = bankWorkspace(false, 5)
      next.preview.items[1].previousDecision = { ...previousChoices, choices: [previousChoices.choices[1]] }
      vi.mocked(api.post).mockResolvedValueOnce({ data: next })
      await user.click(screen.getByRole('button', action))
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision', {
        decision: 'TRANSFER_PREVIOUS', previousDecisionToken: previousChoices.choices[1].token, expectedRevision: 4
      })
      expect(screen.getByRole('combobox', selector)).toHaveValue('')
      expect(screen.getByRole('button', action)).toBeDisabled()
    })

    it('distingue outra compra com o token da revisão sem importar nem transferir a compra da lista', async () => {
      const saved = bankWorkspace(false)
      saved.preview.items[1].previousDecision = { ...previousChoices, choices: [previousChoices.choices[0]] }
      const user = await resumeBank(saved)
      expect(screen.getByRole('button', { name: /Transferir decisão/ })).toBeDisabled()
      await user.selectOptions(screen.getByRole('combobox', { name: 'Lançamento da provisória' }), 'Café da manhã')
      vi.mocked(api.post).mockResolvedValueOnce({ data: bankWorkspace(false, 5) })
      await user.click(screen.getByRole('button', { name: 'É outra compra' }))
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision', {
        decision: 'REVIEW_DISTINCT', previousDecisionToken: previousChoices.token, expectedRevision: 4
      })
      expect(within(screen.getByText('Pendente no arquivo').closest('section')!).getByRole('checkbox')).toBeEnabled()
    })

    it('permite ajustar apenas a mesma fixa lançada quando o valor muda na definitiva', async () => {
      const saved = bankWorkspace(false)
      saved.preview.items[1].previousDecision = {
        reference: '09/2026', label: 'Fixa anterior', canTransfer: false, blockImport: true, retryFixedTransactionId: 971
      }
      const fixed = {
        ...targetInvoiceDetail.transactions[0], id: 971, amount: '26.00', type: 'EXPENSE',
        description: 'Mensalidade lançada', recurringTransactionId: 93, occurrenceKey: '93:2026-09'
      }
      const other = { ...fixed, id: 972, recurringTransactionId: 94, occurrenceKey: '94:2026-09', description: 'Outra fixa' }
      const get = vi.mocked(api.get).getMockImplementation()!
      vi.mocked(api.get).mockImplementation((path: string) => path === '/financial/credit-card-invoices/101'
        ? Promise.resolve({ data: { ...targetInvoiceDetail, transactions: [fixed, other] } }) : get(path))
      const user = await resumeBank(saved)
      const item = within(screen.getByText('Pendente no arquivo').closest('section')!)
      expect(item.getByRole('checkbox')).toBeDisabled()
      expect(item.queryByRole('option', { name: /Outra fixa/ })).not.toBeInTheDocument()
      expect(item.getByRole('button', { name: /Vincular mantendo/ })).toBeEnabled()
      vi.mocked(api.post).mockResolvedValueOnce({ data: bankWorkspace(false, 5) })
      await user.click(item.getByRole('button', { name: /Ajustar de/ }))
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
        expectedRevision: 4, selectedItems: [{ itemId: 'bank-pending', action: 'LINK_FIXED', applyStatementAmount: true,
          fixedTemplateId: 93, occurrenceKey: '93:2026-09', fixedTransactionId: 971 }]
      })
    })

    it('compara o arquivo da mesma origem e confirma com o token da prévia e os mesmos bytes', async () => {
      const user = await resume()
      const dialog = within(screen.getByRole('dialog', refresh))
      const input = dialog.getByLabelText(/Selecione o arquivo atualizado/)
      expect(input).toHaveAttribute('accept', '.csv')
      await user.upload(input, new File(['outro formato'], 'fatura.ofx'))
      expect(dialog.getByRole('alert')).toHaveTextContent('CSV do Nubank')
      expect(api.post).not.toHaveBeenCalled()
      const updated = buildWorkspace({ revision: 5, sourcePreview: {
        ...preview, items: [{ ...previewItems[0], sourceDescription: 'Nova compra' }]
      } })
      vi.mocked(api.post).mockResolvedValueOnce({ data: comparison }).mockResolvedValueOnce({ data: updated })
      await user.upload(input, new File(['novo'], 'setembro.csv', { type: 'text/csv' }))
      const button = await dialog.findByRole('button', confirm)
      const body = {
        expectedRevision: 4, sourceType: 'NUBANK_CSV', fileName: 'setembro.csv',
        fileBase64: 'data:text/csv;base64,bm92bw=='
      }
      expect(api.post).toHaveBeenCalledExactlyOnceWith(url, body, { signal: expect.any(AbortSignal) })
      expect(dialog.getByText(/Decisões preservadas · 2/)).toBeVisible()
      expect(dialog.getByText(/Compra no mercado .*102,75/)).toBeVisible()
      expect(dialog.getByText(/Compra ausente .*Já importado/)).toBeVisible()
      expect(dialog.getByText(/Compra repetida .*parcela 2\/3 · final 1234/)).toBeVisible()
      expect(dialog.getByText('Revisar vínculo no Cash')).toBeVisible()
      expect(dialog.getByText(/serão removidas da conciliação/)).toBeVisible()
      expect(screen.getByRole('button', { name: 'Reiniciar' })).toBeDisabled()
      await user.click(button)
      expect(api.post).toHaveBeenLastCalledWith(url, { ...body, previewToken: comparison.previewToken }, { signal: expect.any(AbortSignal) })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByText('Nova compra')).toBeVisible()
      expect(screen.queryByText('Mercado no arquivo')).not.toBeInTheDocument()
    })

    it.each([
      ['NUBANK_OFX', '.ofx', 'fatura.ofx'],
      ['BRADESCO_CSV', '.csv', 'fatura.csv'],
      ['CAIXA_PDF', '.pdf,.txt', 'fatura.pdf'],
      ['CAIXA_PDF', '.pdf,.txt', 'fatura.txt']
    ])('mantém a origem %s ao selecionar %s e permite cancelar a prévia de %s', async (sourceType, accept, name) => {
      const user = await resume(sourceType)
      vi.mocked(api.post).mockResolvedValueOnce({ data: comparison })
      const input = screen.getByLabelText(/Selecione o arquivo atualizado/)
      expect(input).toHaveAttribute('accept', accept)
      await user.upload(input, new File(['fatura'], name))
      await screen.findByRole('button', confirm)
      await user.click(screen.getByRole('button', { name: 'Cancelar' }))
      expect(api.post).toHaveBeenCalledExactlyOnceWith(url, {
        sourceType, expectedRevision: 4, fileName: name, fileBase64: expect.stringMatching(/^data:.+;base64,/)
      }, { signal: expect.any(AbortSignal) })
      expect(screen.getByRole('button', refresh)).toBeEnabled()
      expect(screen.getByText('Mercado no arquivo')).toBeVisible()
    })

    it('consulta a mesma fatura do Open Finance sob demanda e descarta o resultado se cancelar', async () => {
      let resolve!: (response: { data: typeof comparison }) => void
      vi.mocked(api.post).mockImplementationOnce(() => new Promise(r => { resolve = r }))
      const user = await resume('OPEN_FINANCE')
      expect(api.post).toHaveBeenCalledExactlyOnceWith(url, { expectedRevision: 4, sourceType: 'OPEN_FINANCE' }, { signal: expect.any(AbortSignal) })
      expect(screen.getByRole('dialog', refresh)).toHaveTextContent('Comparando')
      await user.click(screen.getByRole('button', { name: 'Cancelar' }))
      expect(vi.mocked(api.post).mock.calls[0][2]?.signal?.aborted).toBe(true)
      vi.mocked(api.post).mockResolvedValueOnce({ data: { ...comparison, unchanged: true } })
      await user.click(screen.getByRole('button', refresh))
      await act(async () => resolve({ data: comparison }))
      expect(screen.getByRole('dialog', refresh)).toHaveTextContent('A fatura já está atualizada')
      expect(screen.queryByRole('button', confirm)).not.toBeInTheDocument()
      await user.keyboard('{Escape}')
      expect(screen.getByText('Mercado no arquivo')).toBeVisible()
      expect(api.post).toHaveBeenCalledTimes(2)
    })

    it('invalida a prévia quando o banco muda e recarrega a sessão em conflito de revisão', async () => {
      vi.mocked(api.post).mockResolvedValueOnce({ data: comparison })
        .mockRejectedValueOnce({ response: { status: 409, data: { error: 'A fatura mudou no banco.' } } })
        .mockResolvedValueOnce({ data: { ...comparison, previewToken: 'c'.repeat(64) } })
        .mockRejectedValueOnce({ response: { status: 409, data: { code: 'REVISION_CONFLICT', error: 'Sessão alterada.' } } })
      const user = await resume('OPEN_FINANCE')
      await user.click(await screen.findByRole('button', confirm))
      expect(screen.getByRole('alert')).toHaveTextContent('A fatura mudou no banco.')
      expect(screen.queryByRole('button', confirm)).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Consultar novamente' }))
      await user.click(await screen.findByRole('button', confirm))
      expect(api.post).toHaveBeenLastCalledWith(url, {
        expectedRevision: 4, sourceType: 'OPEN_FINANCE', previewToken: 'c'.repeat(64)
      }, { signal: expect.any(AbortSignal) })
      expect(addToastMock).toHaveBeenCalledWith('Sessão alterada.', 'error')
      expect(vi.mocked(api.get).mock.calls.filter(([url]) => url.endsWith('/sessions/2026/9'))).toHaveLength(2)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('substitui um CSV por OFX somente com confirmacao e protecao de sessao e revisao', async () => {
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({
          data: { session: null, preview: null, progress: null, events: [] }
        })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post)
      .mockRejectedValueOnce({
        response: {
          status: 409,
          data: {
            code: 'SESSION_FILE_CONFLICT',
            currentSessionId: 301,
            currentRevision: 1
          }
        }
      })
      .mockResolvedValueOnce({ data: buildWorkspace({ revision: 2 }) })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Escolher arquivo')
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await waitFor(() => expect(fileInput).toBeEnabled(), { timeout: 5000 })
    await user.upload(fileInput, new File(['new'], 'nova-fatura.ofx', { type: 'application/x-ofx' }))
    const analyzeButton = screen.getByRole('button', { name: 'Analisar fatura' })
    await waitFor(() => expect(analyzeButton).toBeEnabled(), { timeout: 5000 })
    await user.click(analyzeButton)

    expect(
      await screen.findByRole(
        'heading',
        { name: 'Substituir arquivo da conciliação?' },
        { timeout: 5000 }
      )
    ).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Substituir e reiniciar' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).toMatchObject({
      replace: true,
      expectedSessionId: 301,
      expectedRevision: 1,
      sourceType: 'NUBANK_OFX',
      fileName: 'nova-fatura.ofx'
    })
  }, 20_000)

  it('permite selecionar novamente o mesmo arquivo depois de cancelar a substituicao', async () => {
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({
          data: { session: null, preview: null, progress: null, events: [] }
        })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    const conflictError = {
      response: {
        status: 409,
        data: {
          code: 'SESSION_FILE_CONFLICT',
          currentSessionId: 301,
          currentRevision: 1
        }
      }
    }
    vi.mocked(api.post)
      .mockRejectedValueOnce(conflictError)
      .mockRejectedValueOnce(conflictError)
      .mockResolvedValueOnce({ data: buildWorkspace({ revision: 2 }) })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Escolher arquivo')
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await waitFor(() => expect(fileInput).toBeEnabled())
    const replacementFile = new File(['new'], 'mesma-fatura.csv', { type: 'text/csv' })

    await user.upload(fileInput, replacementFile)
    const firstAnalyzeButton = screen.getByRole('button', { name: 'Analisar fatura' })
    await waitFor(() => expect(firstAnalyzeButton).toBeEnabled(), { timeout: 5000 })
    await user.click(firstAnalyzeButton)
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Substituir arquivo da conciliação?' },
        { timeout: 5000 }
      )
    ).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { name: 'Substituir arquivo da conciliação?' })
      ).not.toBeInTheDocument()
    })
    expect(api.post).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(fileInput).toHaveValue(''))
    expect(screen.getByRole('button', { name: 'Analisar fatura' })).toBeDisabled()

    await user.upload(fileInput, replacementFile)
    const analyzeButton = screen.getByRole('button', { name: 'Analisar fatura' })
    await waitFor(() => expect(analyzeButton).toBeEnabled(), { timeout: 5000 })
    await user.click(analyzeButton)

    expect(
      await screen.findByRole(
        'heading',
        { name: 'Substituir arquivo da conciliação?' },
        { timeout: 5000 }
      )
    ).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(2)
    await user.click(screen.getByRole('button', { name: 'Substituir e reiniciar' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(3))
    expect(vi.mocked(api.post).mock.calls[2]?.[1]).toMatchObject({
      replace: true,
      expectedSessionId: 301,
      expectedRevision: 1,
      fileName: 'mesma-fatura.csv'
    })
  }, 20_000)

  it.each(['detalhada', 'lado a lado'])('vincula a fixa escolhida fora das sugestões na vista %s', async (view) => {
    const fixed = { ...targetInvoiceDetail.transactions[5], id: view === 'detalhada' ? null : undefined,
      isFixedProjection: view === 'detalhada' ? true : undefined, description: 'Dropbox Plus (Mensal)',
      fixedTemplateId: 45, occurrenceKey: '45:2026-09', amount: '69.00' }
    const key = 'projected-fixed:45:45:2026-09'
    const materialized = { ...fixed, id: 912, amount: '68.76', recurringTransactionId: 45, fixedTemplateId: null,
      isProjected: false, isFixedProjection: false }
    let saved = false
    const previousGet = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation((url: string) => url === '/financial/credit-card-invoices/101'
      ? Promise.resolve({ data: { ...targetInvoiceDetail, transactions: [...targetInvoiceDetail.transactions, saved ? materialized : fixed] } })
      : previousGet(url))
    const sourcePreview = { ...preview, items: preview.items.map(item => item.id === 'bank-pending'
      ? { ...item, sourceDescription: 'Paypal *Dropbox', amount: '68.76',
          ...(view === 'lado a lado' ? { status: 'SIMILAR', matchedTransactions: [fixedMatch] } : {}) }
      : item) }
    const linked = buildWorkspace({ sourcePreview, revision: 2, resolutions: { 'bank-pending': 'LINKED_FIXED' },
      transactionIds: { 'bank-pending': [912] },
      resolutionData: { 'bank-pending': { mode: 'MATERIALIZED_FIXED', transactionId: 912,
        fixedTemplateId: 45, occurrenceKey: fixed.occurrenceKey, matchKey: 'transaction:912' } } })
    vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) }).mockImplementationOnce(async () => {
      saved = true
      return { data: linked }
    })
    const user = await renderAnalyzedPage()
    const detailed = () => within(screen.getByText('Paypal *Dropbox').closest('section')!)
    const button = { name: /Vincular e lançar R\$\s*68,76/ }
    const counterpart = { name: 'Selecionar contraparte na fatura do Zenit' }
    const marketDraft = within(screen.getByText('Mercado no arquivo').closest('section')!).getByRole('textbox', { name: 'Descrição a lançar' })
    await user.clear(marketDraft)
    await user.type(marketDraft, 'Mercado revisado')
    await user.selectOptions(detailed().getByRole('combobox', counterpart), 'transaction:504')
    expect(detailed().queryByRole('button', button)).not.toBeInTheDocument()
    expect(detailed().getByRole('button', { name: 'Confirmar correspondencia existente' })).toBeEnabled()
    if (view === 'detalhada') {
      await user.selectOptions(detailed().getByRole('combobox', counterpart), '')
      expect(detailed().queryByRole('button', button)).not.toBeInTheDocument()
      await user.selectOptions(detailed().getByRole('combobox', counterpart), key)
      expect(detailed().queryByRole('button', { name: 'Confirmar correspondencia existente' })).not.toBeInTheDocument()
      expect(detailed().getAllByRole('button', button)).toHaveLength(1)
      expect(detailed().queryByRole('button', { name: /Vincular mantendo/ })).not.toBeInTheDocument()
      await user.click(detailed().getByRole('button', button))
    } else {
      await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
      const files = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
      await user.click(getFileSelectionButton(files, 'bank-pending', /Paypal \*Dropbox/))
      const rows = screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' })
      await user.click(within(getZenitItem(rows, key)).getByRole('button'))
      expect(screen.queryByRole('button', { name: 'Confirmar correspondencia existente' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', button))
      await user.click(screen.getByRole('button', { name: 'Visualização detalhada' }))
    }
    expect(vi.mocked(api.post).mock.calls).toHaveLength(2)
    expect(api.post).toHaveBeenLastCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
      expectedRevision: 1, selectedItems: [{ itemId: 'bank-pending', action: 'LINK_FIXED', applyStatementAmount: true,
        fixedTemplateId: 45, occurrenceKey: fixed.occurrenceKey }]
    })
    expect(await detailed().findByText(fixed.description)).toBeVisible()
    expect(detailed().getByRole('link', { name: 'Abrir' })).toHaveAttribute('href', '/financial/transactions/912')
    expect(detailed().getByRole('button', { name: 'Remover vínculo' })).toBeEnabled()
    expect(detailed().queryByRole('button', { name: /^(Vincular|Ajustar de)/i })).not.toBeInTheDocument()
    const market = within(screen.getByText('Mercado no arquivo').closest('section')!)
    expect(market.getByRole('textbox', { name: 'Descrição a lançar' })).toHaveValue('Mercado revisado')
    expect(market.queryByRole('option', { name: /Dropbox Plus/ })).not.toBeInTheDocument()
  }, 20_000)

  it.each(['MANUAL_PROJECTED', 'PROJECTED_MATCH'])('mostra somente a ação de remover a fixa já vinculada (%s) nas duas vistas', async (mode) => {
    const linkedWorkspace = buildWorkspace({ revision: 4, resolutions: { 'bank-fixed': 'LINKED_FIXED' },
      resolutionData: { 'bank-fixed': { mode,
        fixedTemplateId: 77, occurrenceKey: fixedMatch.occurrenceKey, matchKey: fixedMatch.matchKey } } })
    vi.mocked(api.post).mockResolvedValueOnce({ data: linkedWorkspace })
    const user = await renderAnalyzedPage()
    const linked = within(screen.getByText('Netflix no arquivo').closest('section')!)
    const linkAction = { name: /^(Vincular|Ajustar de|Confirmar correspond)/i }
    expect(linked.getByRole('button', { name: 'Remover vínculo' })).toBeEnabled()
    expect(linked.queryByRole('button', linkAction)).not.toBeInTheDocument()
    expect(linked.queryByRole('combobox')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
    const files = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    await user.click(getFileSelectionButton(files, 'bank-fixed', /Netflix no arquivo/))
    expect(screen.getByRole('button', { name: 'Remover vínculo' })).toBeEnabled()
    expect(screen.queryByRole('button', linkAction)).not.toBeInTheDocument()
    const rows = screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' })
    expect(within(getZenitItem(rows, 'transaction:504')).getByRole('button')).toBeDisabled()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it.each(['detalhada', 'lado a lado'])('ajusta pelo ID a fixa já lançada, inclusive legada, na vista %s', async view => {
    const base = targetInvoiceDetail.transactions[5]
    const rows = [
      { ...base, description: 'Duplicada A' },
      { ...base, description: 'Duplicada B' },
      { ...base, description: 'Sem identidade', occurrenceKey: null },
      { ...base, description: 'Outro mês', occurrenceKey: '77:2026-10' },
      { ...base, description: 'Mensalidade já lançada', id: 971, amount: '26.00', type: 'EXPENSE',
        isProjected: false, isFixedProjection: false, recurringTransactionId: 93, fixedTemplateId: null,
        installmentNumber: 1, totalInstallments: 1,
        occurrenceKey: view === 'detalhada' ? '93:2026-09' : null }
    ]
    const previousGet = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation((url: string) => url === '/financial/credit-card-invoices/101'
      ? Promise.resolve({ data: { ...targetInvoiceDetail, transactions: rows } }) : previousGet(url))
    const user = await renderAnalyzedPage()
    const pending = within(screen.getByText('Pendente no arquivo').closest('section')!)
    expect(pending.queryByRole('option', { name: /Duplicada|Sem identidade|Outro mês/ })).not.toBeInTheDocument()
    if (view === 'detalhada') {
      await user.selectOptions(pending.getByRole('combobox', { name: 'Selecionar contraparte na fatura do Zenit' }), 'transaction:971')
    } else {
      await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
      await user.click(getFileSelectionButton(screen.getByRole('region', { name: 'Itens do arquivo da fatura' }), 'bank-pending', /Pendente no arquivo/))
      const systemRows = screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' })
      await user.click(within(getZenitItem(systemRows, 'transaction:971')).getByRole('button'))
    }
    expect(screen.queryByRole('button', { name: 'Confirmar correspondencia existente' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Ajustar de R\$\s*26,00 para R\$\s*25,00 e vincular/ }))
    expect(api.post).toHaveBeenLastCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
      expectedRevision: 1, selectedItems: [{ itemId: 'bank-pending', action: 'LINK_FIXED', applyStatementAmount: true,
        fixedTemplateId: 93, occurrenceKey: '93:2026-09', fixedTransactionId: 971 }]
    })
  })

  describe('valor mantido na fixa lançada', () => {
    const keep = { name: /Vincular mantendo R\$\s*68,75/ }
    const adjust = { name: /Ajustar de R\$\s*68,75 para R\$\s*68,76 e vincular/ }
    const message = 'Vínculo salvo com o valor do Cash.'
    function prepare(options: { amount?: string; returnedAmount?: string; completed?: boolean } = {}) {
      const { amount = '68.75', returnedAmount = amount, completed = false } = options
      const fixed = {
        ...targetInvoiceDetail.transactions[0], id: 971, amount, type: 'EXPENSE',
        description: 'Mensalidade lançada', recurringTransactionId: 93, occurrenceKey: '93:2026-09'
      }
      const previousGet = vi.mocked(api.get).getMockImplementation()!
      const match = { ...fixedMatch, id: fixed.id, matchKey: 'transaction:971', matchSource: 'TRANSACTION',
        fixedTemplateId: 93, description: fixed.description, amount, occurrenceKey: fixed.occurrenceKey }
      const items = preview.items
        .filter(item => !completed || item.id === 'bank-pending')
        .map(item => item.id === 'bank-pending'
          ? { ...item, amount: '68.76', signedAmount: '-68.76', status: 'SIMILAR',
              reason: 'AMOUNT_DIVERGENCE', matchedTransactions: [match] }
          : item)
      const sourcePreview = {
        ...preview,
        items,
        summary: { ...preview.summary, totalItems: items.length, similarCount: items.length, pendingCount: 0 }
      }
      const linked = buildWorkspace({ sourcePreview, status: completed ? 'COMPLETED' : 'OPEN',
        revision: 2, resolutions: { 'bank-pending': 'LINKED_FIXED' },
        transactionIds: { 'bank-pending': [fixed.id] },
        resolutionData: { 'bank-pending': { mode: 'MATERIALIZED_FIXED', transactionId: fixed.id,
          fixedTemplateId: 93, occurrenceKey: fixed.occurrenceKey, matchKey: match.matchKey, keptCashAmount: returnedAmount } } })
      vi.mocked(api.get).mockImplementation((url: string) => {
        if (url === '/financial/credit-card-invoices/101') {
          return Promise.resolve({ data: { ...targetInvoiceDetail, transactions: [fixed] } })
        }
        if (completed && url.endsWith('/sessions/2026/9')) return Promise.resolve({ data: linked })
        return previousGet(url)
      })
      if (completed) return
      vi.mocked(api.post).mockResolvedValueOnce({ data: buildWorkspace({ sourcePreview }) })
        .mockResolvedValue({ data: { ...linked, commitResult: {
          statement: preview.statement, summary: { selectedCount: 1, createdCount: 0, linkedFixedCount: 1,
            skippedDuplicateCount: 0, skippedNotImportableCount: 0, failedCount: 0 },
          results: [{ itemId: 'bank-pending', status: 'LINKED_FIXED', message, createdTransactionIds: [] }]
        } } })
    }

    it.each(['detalhada', 'lado a lado'])('preserva o centavo do Cash e permite remover o vínculo na vista %s', async view => {
      prepare()
      const user = await renderAnalyzedPage()
      if (view === 'lado a lado') {
        await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
        await user.click(getFileSelectionButton(screen.getByRole('region', { name: 'Itens do arquivo da fatura' }), 'bank-pending', /Pendente no arquivo/))
      }
      expect(await screen.findByRole('button', adjust)).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Similares (6)' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'OK (0)' })).toBeVisible()
      expect(screen.getByText(/preserva a diferença de R\$\s*0,01/)).toBeVisible()
      await user.click(screen.getByRole('button', keep))
      expect(api.post).toHaveBeenLastCalledWith('/financial/credit-cards/1/reconciliation/sessions/301/commit', {
        expectedRevision: 1, selectedItems: [{ itemId: 'bank-pending', action: 'LINK_FIXED', keepCashAmount: '68.75',
          fixedTemplateId: 93, occurrenceKey: '93:2026-09', fixedTransactionId: 971 }]
      })
      expect(await screen.findByText(/Valor de R\$\s*68,75 mantido no Cash\. Diferença aceita de R\$\s*0,01/)).toBeVisible()
      expect(screen.getByText('OK')).toBeVisible()
      expect(screen.getByRole('button', { name: 'OK (1)' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'Similares (5)' })).toBeVisible()
      expect(addToastMock).toHaveBeenCalledWith(message, 'success')
      expect(screen.queryByRole('button', adjust)).not.toBeInTheDocument()
      expect(screen.queryByRole('button', keep)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remover vínculo' })).toBeEnabled()
    })

    it('exibe a diferença aceita em OK também na conciliação concluída e no CSV', async () => {
      prepare({ completed: true })
      const user = userEvent.setup()
      render(<CreditCardReconciliationPage />)
      await screen.findByText('Fixa conciliada')
      await user.click(screen.getByRole('button', { name: 'Similares (0)' }))
      expect(screen.queryByText('Fixa conciliada')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'OK (1)' }))
      expect(screen.getByText('Fixa conciliada')).toBeVisible()
      expect(screen.getByText(/Diferença aceita de R\$\s*0,01/)).toBeVisible()
      await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
      const csv = vi.mocked(downloadCsvFile).mock.lastCall?.[1]
      expect(csv).toContain('Ja_conciliados;1')
      expect(csv).toContain('Similares;0')
      expect(csv).toMatch(/;6;OK;Valor de R\$\s*68,75 mantido no Cash\. Diferença aceita de R\$\s*0,01\./)
    })

    it('não oferece manter quando os valores coincidem', async () => {
      prepare({ amount: '68.76' })
      await renderAnalyzedPage()
      expect(await screen.findByRole('button', { name: /Vincular lançamento de R\$\s*68,76/ })).toBeEnabled()
      expect(screen.queryByRole('button', { name: /Vincular mantendo/ })).not.toBeInTheDocument()
    })

    it('alerta se a resposta não confirma o valor escolhido', async () => {
      prepare({ returnedAmount: '68.76' })
      const user = await renderAnalyzedPage()
      await user.click(await screen.findByRole('button', keep))
      await waitFor(() => expect(addToastMock).toHaveBeenCalledWith(
        expect.stringContaining('Não foi possível confirmar se o valor do Cash foi mantido'), 'error'))
      expect(addToastMock).not.toHaveBeenCalledWith(message, 'success')
    })
  })

  it('confirma a contraparte visual selecionada como checkpoint persistido', async () => {
    const confirmedWorkspace = buildWorkspace({
      revision: 2,
      resolutions: { 'bank-pending': 'CONFIRMED_EXISTING' },
      transactionIds: { 'bank-pending': [504] }
    })
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: openWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url.endsWith('/sessions/301/items/bank-pending/decision')) {
        return Promise.resolve({ data: confirmedWorkspace })
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Mercado no arquivo')
    const pendingCard = screen.getByText('Pendente no arquivo').closest('section') as HTMLElement
    const counterpartOption = within(pendingCard).getByRole('option', {
      name: /Sem correspondencia no Zenit/
    })
    await user.selectOptions(
      counterpartOption.parentElement as HTMLSelectElement,
      'transaction:504'
    )
    await user.click(
      within(pendingCard).getByRole('button', {
        name: 'Confirmar correspondencia existente'
      })
    )

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision',
        {
          expectedRevision: 1,
          decision: 'CONFIRM_EXISTING',
          transactionIds: [504]
        }
      )
    })
    expect(
      await screen.findByText('Existente confirmado', undefined, { timeout: 10_000 })
    ).toBeInTheDocument()
    expect(within(pendingCard).getByText('OK')).toBeInTheDocument()
    expect(within(pendingCard).queryByText('Pendente')).not.toBeInTheDocument()
    expect(
      within(pendingCard).queryByText('Lancamento existente confirmado nesta conciliacao.')
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'OK (1)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pendentes (0)' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Pendentes (0)' }))
    expect(screen.queryByText('Pendente no arquivo')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'OK (1)' }))
    const confirmedCard = screen.getByText('Pendente no arquivo').closest('section') as HTMLElement
    expect(within(confirmedCard).getByText('OK')).toBeInTheDocument()
    expect(within(confirmedCard).getByText('Existente confirmado')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Todos (6)' }))
    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    const zenitRegion = screen.getByRole('region', { name: 'Lançamentos da fatura no Zenit' })
    expect(within(getFileItem(fileRegion, 'bank-pending')).getByText('OK')).toBeInTheDocument()
    await user.click(
      getFileSelectionButton(fileRegion, 'bank-pending', /Pendente no arquivo/)
    )
    expect(
      screen.getByText('Lancamento existente confirmado nesta conciliacao.')
    ).toBeInTheDocument()
    await user.click(getFileSelectionButton(fileRegion, 'bank-market', /Mercado no arquivo/))
    expect(within(getZenitItem(zenitRegion, 'transaction:504')).getByRole('button')).toBeDisabled()
    expect(within(getZenitItem(zenitRegion, 'transaction:501')).getByRole('button')).toBeEnabled()
  }, 20_000)

  it('remove a confirmacao existente nos dois modos sem sugerir exclusao financeira', async () => {
    const autoMatchPreview = {
      ...preview,
      items: preview.items.map((item) =>
        item.id === 'bank-pending'
          ? {
              ...item,
              status: 'OK',
              reason: 'EXACT',
              matchedTransactions: [
                matchedTransaction(504, 'Sem correspondencia no Zenit', '25.00')
              ]
            }
          : item
      )
    }
    const suppressedPreview = {
      ...autoMatchPreview,
      items: autoMatchPreview.items.map((item) =>
        item.id === 'bank-pending'
          ? { ...item, status: 'PENDING', operationalMatchState: 'SUPPRESSED' }
          : item
      )
    }
    const confirmedWorkspace = buildWorkspace({
      sourcePreview: autoMatchPreview,
      revision: 2,
      resolutions: { 'bank-pending': 'CONFIRMED_EXISTING' },
      transactionIds: { 'bank-pending': [504] },
      resolutionData: { 'bank-pending': { mode: 'AUTO_EXACT' } }
    })
    const unconfirmedWorkspace = buildWorkspace({
      sourcePreview: suppressedPreview,
      revision: 3,
      resolutionData: {
        'bank-pending': {
          mode: 'AUTO_MATCH_SUPPRESSED',
          suppressedResolution: 'CONFIRMED_EXISTING',
          transactionId: 504,
          transactionIds: [504]
        }
      }
    })
    let resolveDecision!: (value: { data: typeof unconfirmedWorkspace }) => void
    const decisionRequest = new Promise<{ data: typeof unconfirmedWorkspace }>((resolve) => {
      resolveDecision = resolve
    })

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: confirmedWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url.endsWith('/sessions/301/items/bank-pending/decision')) {
        return decisionRequest
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    const confirmedCard = (await screen.findByText('Pendente no arquivo')).closest(
      'section'
    ) as HTMLElement
    expect(
      within(confirmedCard).getByRole('button', { name: 'Remover vínculo' })
    ).toBeEnabled()
    expect(within(confirmedCard).getByText('Relacionado automaticamente')).toBeInTheDocument()
    expect(within(confirmedCard).getByText('1 correspondência encontrada')).toBeInTheDocument()
    expect(
      within(confirmedCard).getByText(
        /Remove apenas a confirmação desta conciliação; o lançamento financeiro não será alterado\./
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    await user.click(getFileSelectionButton(fileRegion, 'bank-pending', /Pendente no arquivo/))
    expect(
      screen.getByText('Lançamento relacionado automaticamente nesta conciliação.')
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Remove apenas a confirmação desta conciliação; o lançamento financeiro não será alterado\./
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remover vínculo' }))

    expect(
      await screen.findByRole('heading', { name: 'Remover vínculo com o lançamento?' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Apenas a confirmação desta conciliação será removida. O lançamento financeiro existente não será alterado.'
      )
    ).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()

    const removeExistingButtons = screen.getAllByRole('button', { name: 'Remover vínculo' })
    await user.click(removeExistingButtons[removeExistingButtons.length - 1])

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision',
        { expectedRevision: 2, decision: 'UNCONFIRM_EXISTING' }
      )
    })
    expect(
      await screen.findByRole(
        'button',
        { name: 'Processando...' },
        { timeout: 5000 }
      )
    ).toBeDisabled()

    await act(async () => {
      resolveDecision({ data: unconfirmedWorkspace })
      await decisionRequest
    })

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Remover vínculo' })).not.toBeInTheDocument()
    })
    expect(
      screen.getByRole('status')
    ).toHaveTextContent(
      'Possível correspondência destacada. Vínculo removido. Selecione a contraparte para confirmar novamente.'
    )

    await user.click(screen.getByRole('button', { name: 'Visualização detalhada' }))
    const pendingCard = screen.getByText('Pendente no arquivo').closest('section') as HTMLElement
    expect(within(pendingCard).getByText('1 sugestão de correspondência')).toBeInTheDocument()
    expect(
      within(pendingCard).getByText(
        'Vínculo removido. Selecione a contraparte para confirmar novamente.'
      )
    ).toBeInTheDocument()
    expect(within(pendingCard).queryByText('Lancamento ja encontrado.')).not.toBeInTheDocument()
    expect(addToastMock).toHaveBeenCalledWith(
      'Vínculo removido da conciliação. O lançamento financeiro não foi alterado.',
      'success'
    )
  }, 20_000)

  it('remove o vinculo com fixa apenas da conciliacao nos dois modos', async () => {
    const suppressedFixedPreview = {
      ...preview,
      items: preview.items.map((item) =>
        item.id === 'bank-fixed' ? { ...item, status: 'PENDING' } : item
      )
    }
    const linkedWorkspace = buildWorkspace({
      revision: 4,
      resolutions: { 'bank-fixed': 'LINKED_FIXED' }
    })
    const unlinkedWorkspace = buildWorkspace({
      sourcePreview: suppressedFixedPreview,
      revision: 5,
      resolutionData: {
        'bank-fixed': {
          mode: 'AUTO_MATCH_SUPPRESSED',
          suppressedResolution: 'LINKED_FIXED',
          fixedTemplateId: 77,
          occurrenceKey: '77:2026-09'
        }
      }
    })
    let resolveDecision!: (value: { data: typeof unlinkedWorkspace }) => void
    const decisionRequest = new Promise<{ data: typeof unlinkedWorkspace }>((resolve) => {
      resolveDecision = resolve
    })

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: linkedWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url.endsWith('/sessions/301/items/bank-fixed/decision')) {
        return decisionRequest
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    const linkedCard = (await screen.findByText('Netflix no arquivo')).closest(
      'section'
    ) as HTMLElement
    expect(within(linkedCard).getByText('Similar')).toBeVisible()
    expect(
      within(linkedCard).getByRole('button', { name: 'Remover vínculo' })
    ).toBeEnabled()
    expect(
      within(linkedCard).getByText(
        /preserva a recorrência e os lançamentos existentes/
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Visualização lado a lado' }))
    const fileRegion = screen.getByRole('region', { name: 'Itens do arquivo da fatura' })
    await user.click(getFileSelectionButton(fileRegion, 'bank-fixed', /Netflix no arquivo/))
    expect(
      screen.getByText(
        /preserva a recorrência e os lançamentos existentes/
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remover vínculo' }))

    expect(
      await screen.findByRole('heading', { name: 'Remover vínculo com a transação fixa?' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'O item voltará a ficar pendente. A recorrência e os lançamentos existentes serão preservados.'
      )
    ).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()

    const unlinkFixedButtons = screen.getAllByRole('button', { name: 'Remover vínculo' })
    await user.click(unlinkFixedButtons[unlinkFixedButtons.length - 1])

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/financial/credit-cards/1/reconciliation/sessions/301/items/bank-fixed/decision',
        { expectedRevision: 4, decision: 'UNLINK_FIXED' }
      )
    })
    expect(
      await screen.findByRole(
        'button',
        { name: 'Processando...' },
        { timeout: 5000 }
      )
    ).toBeDisabled()

    await act(async () => {
      resolveDecision({ data: unlinkedWorkspace })
      await decisionRequest
    })

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Remover vínculo' })
      ).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Visualização detalhada' }))
    const unlinkedCard = screen.getByText('Netflix no arquivo').closest('section') as HTMLElement
    expect(within(unlinkedCard).getByText('1 sugestão de correspondência')).toBeInTheDocument()
    expect(within(unlinkedCard).getByRole('button', { name: /Vincular e lançar/ })).toBeEnabled()
    expect(addToastMock).toHaveBeenCalledWith(
      'Vínculo removido. Os lançamentos da fatura e a recorrência foram preservados.',
      'success'
    )
  }, 20_000)

  it('explica os estados operacionais que impedem uma confirmacao direta', async () => {
    const operationalStates = [
      {
        state: 'CLAIMED',
        message: 'Este lançamento já foi usado em outro item da conciliação.'
      },
      {
        state: 'OUT_OF_SCOPE',
        message:
          'A correspondência indicada não pertence ou não está disponível na fatura-alvo.'
      },
      {
        state: 'IDENTITY_CHANGED',
        message: 'Os dados do lançamento mudaram durante a análise. Revise a correspondência.'
      },
      {
        state: 'REVERSE_AMBIGUOUS',
        message:
          'A mesma contraparte pode corresponder a mais de um item. Revise antes de confirmar.'
      }
    ] as const
    const operationalPreview = {
      ...preview,
      items: preview.items.map((item, index) => ({
        ...item,
        operationalMatchState: operationalStates[index]?.state
      }))
    }
    const operationalWorkspace = buildWorkspace({ sourcePreview: operationalPreview })

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: operationalWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    render(<CreditCardReconciliationPage />)
    await screen.findByText('Mercado no arquivo')

    operationalStates.forEach(({ message }) => {
      expect(screen.getByText(message)).toBeInTheDocument()
    })
  })

  it('projeta similares e pendentes ja confirmados no filtro OK ao retomar a sessao', async () => {
    const resumedWorkspace = buildWorkspace({
      revision: 3,
      resolutions: {
        'bank-market': 'CONFIRMED_EXISTING',
        'bank-pending': 'CONFIRMED_EXISTING'
      },
      transactionIds: {
        'bank-market': [501],
        'bank-pending': [504]
      }
    })
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: resumedWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)

    const similarCard = (await screen.findByText('Mercado no arquivo')).closest(
      'section'
    ) as HTMLElement
    const pendingConfirmedCard = screen.getByText('Pendente no arquivo').closest(
      'section'
    ) as HTMLElement
    expect(within(similarCard).getByText('OK')).toBeInTheDocument()
    expect(within(similarCard).queryByText('Similar')).not.toBeInTheDocument()
    expect(within(pendingConfirmedCard).getByText('OK')).toBeInTheDocument()
    expect(within(pendingConfirmedCard).queryByText('Pendente')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'OK (2)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Similares (4)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pendentes (0)' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Similares (4)' }))
    expect(screen.queryByText('Mercado no arquivo')).not.toBeInTheDocument()
    expect(screen.queryByText('Pendente no arquivo')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'OK (2)' }))
    expect(screen.getByText('Mercado no arquivo')).toBeInTheDocument()
    expect(screen.getByText('Pendente no arquivo')).toBeInTheDocument()
  })

  it('ignora e restaura item sem recoloca-lo na selecao de importacao', async () => {
    const ignoredWorkspace = buildWorkspace({
      revision: 2,
      resolutions: { 'bank-pending': 'IGNORED' }
    })
    const restoredWorkspace = buildWorkspace({ revision: 3 })
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: openWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((_url: string, body?: any) => {
      return Promise.resolve({
        data: body?.decision === 'IGNORE' ? ignoredWorkspace : restoredWorkspace
      })
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    const pendingCard = (await screen.findByText('Pendente no arquivo')).closest('section') as HTMLElement
    await user.click(within(pendingCard).getByRole('button', { name: 'Ignorar' }))

    await screen.findByText('Ignorado')
    const pendingCheckbox = within(pendingCard).getByRole('checkbox')
    expect(pendingCheckbox).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Marcar tudo' }))
    expect(pendingCheckbox).not.toBeChecked()
    await user.click(within(pendingCard).getByRole('button', { name: 'Voltar a conferir' }))

    await waitFor(() => {
      expect(api.post).toHaveBeenLastCalledWith(
        '/financial/credit-cards/1/reconciliation/sessions/301/items/bank-pending/decision',
        { expectedRevision: 2, decision: 'RESTORE' }
      )
    })
  })

  it('conclui, reabre e reinicia mantendo claro o que nao sera desfeito', async () => {
    const allResolved = Object.fromEntries(
      previewItems.map((item) => [item.id, 'IGNORED' as const])
    )
    const readyWorkspace = buildWorkspace({ resolutions: allResolved })
    const completedWorkspace = buildWorkspace({
      resolutions: allResolved,
      revision: 2,
      status: 'COMPLETED'
    })
    const reopenedWorkspace = buildWorkspace({ resolutions: allResolved, revision: 3 })
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: readyWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((url: string, body?: any) => {
      if (url.endsWith('/status')) {
        return Promise.resolve({
          data: body.status === 'COMPLETED' ? completedWorkspace : reopenedWorkspace
        })
      }
      if (url.endsWith('/reset')) {
        return Promise.resolve({ data: { reset: true, referenceYear: 2026, referenceMonth: 9 } })
      }
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Mercado no arquivo')
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
    expect(await screen.findByText('Concluida')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Atualizar fatura' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reabrir' }))
    expect(await screen.findByText('Em andamento')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Atualizar fatura' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Reiniciar' }))

    expect(
      await screen.findByRole('heading', { name: 'Reiniciar conciliação?' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'O arquivo salvo e os checkpoints de andamento serão removidos. Os lançamentos financeiros já criados e os vínculos com transações fixas já efetivados serão preservados.'
      )
    ).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalledWith(
      '/financial/credit-cards/1/reconciliation/sessions/301/reset',
      expect.anything()
    )

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { name: 'Reiniciar conciliação?' })
      ).not.toBeInTheDocument()
    })
    expect(api.post).not.toHaveBeenCalledWith(
      '/financial/credit-cards/1/reconciliation/sessions/301/reset',
      expect.anything()
    )

    await user.click(screen.getByRole('button', { name: 'Reiniciar' }))
    await screen.findByRole('heading', { name: 'Reiniciar conciliação?' })
    await user.click(screen.getByRole('button', { name: 'Reiniciar conciliação' }))

    await waitFor(() => {
      expect(api.post).toHaveBeenLastCalledWith(
        '/financial/credit-cards/1/reconciliation/sessions/301/reset',
        { expectedRevision: 3, confirmed: true }
      )
    })
    expect(screen.queryByText('Mercado no arquivo')).not.toBeInTheDocument()
    expect(await screen.findByText('Escolher arquivo')).toBeInTheDocument()
  })

  it('mantem a confirmacao de reinicio aberta e reutilizavel quando o POST falha', async () => {
    let rejectReset!: (reason?: unknown) => void
    const resetRequest = new Promise<never>((_resolve, reject) => {
      rejectReset = reject
    })

    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: openWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url.endsWith('/reset')) return resetRequest
      return Promise.reject(new Error(`Unexpected POST request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    await screen.findByText('Mercado no arquivo')

    await user.click(screen.getByRole('button', { name: 'Reiniciar' }))
    await screen.findByRole('heading', { name: 'Reiniciar conciliação?' })
    expect(api.post).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Reiniciar conciliação' }))

    expect(
      await screen.findByRole('button', { name: 'Processando...' }, { timeout: 5000 })
    ).toBeDisabled()
    expect(api.post).toHaveBeenCalledTimes(1)

    await act(async () => {
      rejectReset({ response: { data: { error: 'Falha simulada ao reiniciar' } } })
      await Promise.resolve()
    })

    expect(addToastMock).toHaveBeenCalledWith('Falha simulada ao reiniciar', 'error')
    expect(
      screen.getByRole('heading', { name: 'Reiniciar conciliação?' })
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reiniciar conciliação' })).toBeEnabled()
    })
    expect(screen.queryByRole('button', { name: 'Processando...' })).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('trata nao importavel como informativo terminal sem oferecer decisao de ignorar', async () => {
    const informationalPreview = {
      ...preview,
      summary: {
        ...preview.summary,
        pendingCount: 0,
        notImportableCount: 1,
        importableCount: preview.summary.importableCount - 1
      },
      items: preview.items.map((item) =>
        item.id === 'bank-pending'
          ? {
              ...item,
              status: 'NOT_IMPORTABLE',
              reason: 'NON_IMPORTABLE',
              canImport: false,
              nonImportableReason: 'Linha informativa do arquivo'
            }
          : item
      )
    }
    const informationalWorkspace = buildWorkspace({ sourcePreview: informationalPreview })
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') return Promise.resolve({ data: [invoice] })
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url === '/financial/credit-cards/1/reconciliation/sessions/2026/9') {
        return Promise.resolve({ data: informationalWorkspace })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    const user = userEvent.setup()
    render(<CreditCardReconciliationPage />)
    const informationalCard = (await screen.findByText('Pendente no arquivo')).closest(
      'section'
    ) as HTMLElement

    expect(within(informationalCard).getByText('Nao importavel')).toBeInTheDocument()
    expect(within(informationalCard).getByRole('checkbox')).toBeDisabled()
    expect(within(informationalCard).queryByRole('button', { name: 'Ignorar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nao importaveis (1)' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Marcar tudo' }))
    expect(within(informationalCard).getByRole('checkbox')).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Importar 5 selecionado(s)' })).toBeEnabled()
  })

  it('lista vencidas pela data e exclui referencias pagas do seletor', async () => {
    const secondOverdueInvoice = {
      ...previousInvoice,
      id: 103,
      referenceMonth: 7,
      dueDate: '2026-07-17T12:00:00.000Z',
      status: 'CLOSED'
    }
    const paidInvoice = {
      ...previousInvoice,
      id: 104,
      referenceMonth: 6,
      dueDate: '2026-06-17T12:00:00.000Z',
      status: 'PAID'
    }
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === '/financial/credit-cards') return Promise.resolve({ data: [card] })
      if (url === '/financial/credit-cards/1/invoices') {
        return Promise.resolve({
          data: [invoice, previousInvoice, secondOverdueInvoice, paidInvoice]
        })
      }
      if (url === '/financial/categories') return Promise.resolve({ data: [category] })
      if (url === '/financial/credit-card-invoices/101') {
        return Promise.resolve({ data: targetInvoiceDetail })
      }
      if (url.startsWith('/financial/credit-cards/1/reconciliation/sessions/')) {
        return Promise.resolve({ data: { session: null, preview: null, progress: null, events: [] } })
      }
      return Promise.reject(new Error(`Unexpected GET request: ${url}`))
    })

    render(<CreditCardReconciliationPage />)
    await screen.findByText('Escolher arquivo')
    expect(await screen.findByRole('option', { name: /08\/2026.*Vencida/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /07\/2026.*Vencida/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /06\/2026/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Paga/ })).not.toBeInTheDocument()
  })
})
