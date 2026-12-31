import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Classic from '@/components/financial/BankReconciliationWorkspace';
import Guided from '@/components/financial/BankReconciliationV2Workspace';
import type { BankItem, BankOpenFinancePreview, BankWorkspace } from '@/lib/bank-reconciliation';
import api from '@/lib/api';

vi.mock('@/lib/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('next/link', () => ({ default: ({ children }: any) => <a href="#">{children}</a> }));

const props = { accountId: 12, month: '2026-08', onMonthChange: vi.fn() };
const base = '/financial/open-finance/accounts/12';
const item: BankItem = {
  id: 42, date: '2026-08-01', amount: '-100.00', description: 'Posto Central',
  openFinance: { descriptionRaw: 'PG POSTO CENTRAL 007', category: 'Transporte', merchant: null }
};
const movement = {
  date: item.date, amount: item.amount, description: item.description,
  descriptionRaw: item.openFinance!.descriptionRaw, category: item.openFinance!.category
};
const preview: BankOpenFinancePreview = {
  month: props.month, token: 'reference', bankName: 'Banco do teste',
  closingBalance: null, balanceDate: null, warnings: ['O banco não forneceu saldo histórico.'],
  credits: '0', debits: '300.00', movements: [
    { ...movement, id: 'a', status: 'NEW' },
    { ...movement, id: 'b', status: 'REVIEW', description: 'Posto Norte', reason: 'Possível duplicidade com OFX' },
    { ...movement, id: 'c', status: 'EXISTING', description: 'Posto Sul' },
  ]
};
let data: BankWorkspace;
let category: number;

// jsdom does not implement the modal dialog lifecycle.
const { showModal, close } = HTMLDialogElement.prototype;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterAll(() => { Object.assign(HTMLDialogElement.prototype, { showModal, close }); });

beforeEach(() => {
  vi.clearAllMocks();
  category = 9;
  data = {
    account: { id: props.accountId, name: 'Conta pessoal', isActive: true },
    openFinance: { bankName: 'Banco do teste', maskedNumber: '•••12' },
    month: props.month, session: null, items: [], page: 1, pageSize: 50, total: 0, imports: [], history: [],
    summary: { total: 0, pending: 0, confirmed: 0, ignored: 0, credits: '0', debits: '0', unmatchedTransactions: 0, restrictedTransactions: 0 }
  };
  vi.mocked(api.get).mockImplementation(async url => {
    if (url.endsWith('/diagnostics')) return { data: { warnings: [], statementClosing: null, cashClosing: null } } as any;
    if (url === '/financial/categories') return { data: [
      { id: 1, type: 'EXPENSE', name: 'Veículo' }, { id: 9, type: 'EXPENSE', parentId: 1, name: 'Combustível' },
      { id: 2, type: 'INCOME', name: 'Salário' }, { id: 3, type: 'EXPENSE', name: 'Desativada', isActive: false }
    ] } as any;
    if (url === '/financial/accounts') return { data: [] } as any;
    if (url.endsWith('/description-suggestion')) return { data: {
      suggestedCategoryId: category, suggestionCount: 4, suggestedDescription: 'Abastecimento',
      historyReason: 'Descrição confirmada em 4 de 5 conciliações (contas e cartões).'
    } } as any;
    return { data } as any;
  });
  vi.mocked(api.post).mockImplementation(async url => {
    if (url === `${base}/preview`) return { data: preview };
    if (url === `${base}/import`) {
      data = { ...data, items: [item], total: 1, summary: { ...data.summary, total: 1, pending: 1 } };
      return { data: { created: 1, reused: 0 } };
    }
    if (url.endsWith('/suggestions/batch')) return { data: { results: [{ itemId: item.id, candidates: [], diagnosis: 'MISSING' }] } };
    return { data: {} };
  });
});

const search = () => screen.findByRole('button', { name: 'Buscar extrato via Open Finance' });
const apiWrites = () => vi.mocked(api.post).mock.calls.filter(([url]) => url.startsWith(base));

describe('Conciliação por Open Finance', () => {
  it('pede confirmação para um arquivo que possa repetir movimentos do Open Finance', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: {
      bank: 'NUBANK', inMonth: 1, existing: 0, outsideCount: 0, sample: [], warnings: [],
      openingBalance: null, closingBalance: null, credits: '0.00', debits: '-25.00',
      overlap: { token: 'conferencia', conflicts: ['Padaria do Centro'] }
    } });
    render(<Classic {...props} />);
    const upload = await screen.findByLabelText('Selecionar extrato OFX ou CSV');
    fireEvent.change(upload, { target: { files: [new File(['movimento'], 'extrato.csv')] } });
    const confirm = await screen.findByRole('button', { name: 'Iniciar Conciliação' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText('Padaria do Centro')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Conferi que são movimentos diferentes/));
    fireEvent.click(confirm);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(expect.stringMatching(/\/imports$/),
      expect.objectContaining({ overlapToken: 'conferencia' })));
  });

  it.each([['clássica', Classic], ['guiada', Guided]] as const)('na versão %s, busca sob demanda, separa possíveis duplicatas e confirma só os movimentos escolhidos', async (_version, Workspace) => {
    render(<Workspace {...props} />);
    const open = await search();
    expect(apiWrites()).toHaveLength(0);
    expect(screen.getByLabelText('Selecionar extrato OFX ou CSV')).toBeInTheDocument();
    fireEvent.click(open);
    const dialog = within(screen.getByRole('dialog', { name: 'Prévia do Open Finance' }));
    await dialog.findByText('Possível duplicidade com OFX');
    expect(apiWrites()).toEqual([[`${base}/preview`, { month: props.month }, expect.objectContaining({ signal: expect.any(AbortSignal) })]]);
    expect(dialog.getByText('O banco não forneceu saldo histórico.')).toBeInTheDocument();
    const normal = dialog.getByRole('checkbox', { name: /Incluir Posto Central/ });
    const review = dialog.getByRole('checkbox', { name: /Incluir Posto Norte/ });
    expect(normal).toBeChecked();
    expect(review).not.toBeChecked();
    expect(dialog.getByRole('checkbox', { name: /Incluir Posto Sul/ })).toBeDisabled();
    const submit = dialog.getByRole('button', { name: 'Importar selecionados' });
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Selecionar todos os novos' }));
    expect(submit).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: 'Ver itens para conferir' }));
    expect(normal).not.toBeInTheDocument();
    fireEvent.click(review);
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiWrites()[1]).toEqual([`${base}/import`, { token: preview.token, month: props.month, ids: ['b'] }, expect.any(Object)]);
    expect(await screen.findByText(/Original do banco · PG POSTO/)).toBeInTheDocument();
    expect(screen.getByText(/Categoria externa · Transporte/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buscar extrato via Open Finance' })).toBeEnabled();
    expect(vi.mocked(api.post).mock.calls.every(([url]) => url.startsWith(base) || url.endsWith('/suggestions/batch'))).toBe(true);
  });

  it('preserva a seleção entre páginas e evita a inclusão em lote dos itens para conferir', async () => {
    const newRows = Array.from({ length: 51 }, (_, n) => ({ ...preview.movements[0], id: String(n), description: `Mercado ${n}` }));
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ...preview, movements: [...newRows, preview.movements[1]] } });
    render(<Classic {...props} />);
    fireEvent.click(await search());
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'Selecionar todos os novos do mês' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /Incluir Mercado 0 em/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Próxima' }));
    expect(dialog.getByRole('checkbox', { name: /Incluir Mercado 50 em/ })).not.toBeChecked();
    expect(dialog.getByRole('checkbox', { name: /Incluir Posto Norte/ })).not.toBeChecked();
    expect(dialog.getByText('Seleção do mês · 1 de 52')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Importar selecionados' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiWrites()[1][1]).toEqual({ token: preview.token, month: props.month, ids: ['0'] });
  });

  it('descarta uma resposta de outro período e bloqueia a importação', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ...preview, month: '2026-07' } });
    render(<Classic {...props} />);
    fireEvent.click(await search());
    expect(await screen.findByRole('alert')).toHaveTextContent('O período retornado não corresponde ao mês selecionado');
    expect(screen.queryByRole('button', { name: 'Importar selecionados' })).not.toBeInTheDocument();
  });

  it('oferece somente prévia no mês concluído e descarta os dados ao cancelar', async () => {
    data.session = { id: 71, month: props.month, status: 'COMPLETED' };
    render(<Guided {...props} />);
    fireEvent.click(await search());
    await screen.findByText('Posto Norte');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Importar/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByText('Posto Norte')).not.toBeInTheDocument();
    expect(apiWrites()).toHaveLength(1);
  });

  it('oculta o acesso ao Open Finance sem vínculo autorizado e preserva o fluxo OFX', async () => {
    data.openFinance = null;
    render(<Classic {...props} />);
    await screen.findByLabelText('Selecionar extrato OFX ou CSV');
    expect(screen.queryByRole('button', { name: /Buscar extrato via Open Finance/ })).not.toBeInTheDocument();
    expect(apiWrites()).toHaveLength(0);
  });

  it('requer uma nova prévia em caso de conflito, sem repetir a importação', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce({ response: { data: { error: 'Prévia expirada' } } });
    render(<Classic {...props} />);
    fireEvent.click(await search());
    fireEvent.click(await screen.findByRole('button', { name: 'Importar selecionados' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Prévia expirada');
    fireEvent.click(screen.getByRole('button', { name: 'Buscar novamente' }));
    await screen.findByRole('button', { name: 'Importar selecionados' });
    expect(apiWrites().map(([url]) => url)).toEqual([`${base}/preview`, `${base}/import`, `${base}/preview`]);
  });

  async function createMissing() {
    data.items = [item];
    data.total = data.summary.total = data.summary.pending = 1;
    render(<Guided {...props} />);
    fireEvent.click(await screen.findByText('Outras ações para este movimento'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar lançamento faltante' }));
    return screen.findByRole('button', { name: /Usar descrição · Abastecimento/ });
  }

  it('preserva a descrição, sugere cada campo separadamente e exige confirmação', async () => {
    const useDescription = await createMissing();
    const input = screen.getByRole('textbox', { name: 'Descrição *' });
    const confirm = screen.getByRole('button', { name: 'Criar e conciliar' });
    expect(input).toHaveValue('Posto Central');
    expect(screen.getByText(/Descrição confirmada em 4 de 5/)).toBeVisible();
    expect(screen.queryByText(/4 confirmações/)).not.toBeInTheDocument();
    expect(confirm).toBeDisabled();
    fireEvent.click(useDescription);
    expect(input).toHaveValue('Abastecimento');
    expect(confirm).toBeDisabled();
    const useCategory = screen.getByRole('button', { name: 'Usar categoria · Veículo / Combustível' });
    fireEvent.click(useCategory);
    expect(confirm).toBeEnabled();
    expect(screen.getByText(/Original do banco · PG POSTO/)).toBeInTheDocument();
    expect(vi.mocked(api.post).mock.calls.some(([url]) => url.endsWith('/transactions'))).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/financial/accounts/12/reconciliation-v2/2026-08/transactions',
      { itemIds: [42], description: 'Abastecimento', effectiveDate: item.date, categoryId: 9, transferAccountId: undefined }));
  });

  it('oculta a sugestão de despesa ao trocar o tipo para transferência', async () => {
    await createMissing();
    fireEvent.click(screen.getByRole('checkbox', { name: /transferência entre minhas contas/ }));
    expect(screen.queryByText(/Descrição confirmada em/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Usar (categoria|descrição)/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Descrição *' })).toHaveValue('Posto Central');
  });

  it.each([2, 3, 99])('rejeita uma categoria de outro tipo, inativa ou indisponível (%s)', async id => {
    category = id;
    await createMissing();
    expect(screen.queryByRole('button', { name: /Usar categoria/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Criar e conciliar' })).toBeDisabled();
  });
});
