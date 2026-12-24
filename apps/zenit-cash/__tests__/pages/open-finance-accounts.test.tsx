import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AccountsPage from '@/pages/financial/accounts';
import api from '@/lib/api';
import type { OpenFinanceBalance, OpenFinanceConnection, OpenFinanceLink } from '@/lib/open-finance';

const auth = { userId: 19, companyId: 10 };
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: React.PropsWithChildren) => children }));
vi.mock('@/components/ui/AccessGuard', () => ({ PageGuard: ({ children }: React.PropsWithChildren) => children }));
vi.mock('@/components/ui/ToastContext', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
vi.mock('next/router', () => ({ useRouter: () => ({ asPath: '/financial/accounts' }) }));
vi.mock('next/link', () => ({ default: ({ children }: React.PropsWithChildren) => <a>{children}</a> }));
vi.mock('@/lib/api', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));

const account = { id: 1, name: 'Principal', type: 'CHECKING', purpose: 'GENERAL', isActive: true, balance: '300.00' };
const accounts = [
  account,
  { ...account, id: 2, name: 'Reserva', type: 'SAVINGS' },
  { ...account, id: 3, name: 'Inativa', isActive: false },
  { ...account, id: 4, name: 'Carteira', type: 'CASH' },
  { ...account, id: 5, name: 'Provisões', purpose: 'BUDGET' },
  { ...account, id: 6, name: 'Cartão', type: 'CREDIT_CARD' }
];
const first: OpenFinanceLink = { accountId: 1, bankName: 'Nubank', maskedNumber: '••0197', balance: null };
const second = { ...first, accountId: 2, bankName: 'Inter' };
const balance: OpenFinanceBalance = {
  amount: '250.15', cashBalance: '300.00', difference: '-49.85',
  updatedAt: '2026-10-30T15:00:00Z', checkedAt: '2026-10-31T15:40:00Z',
  blocked: '40.00', invested: null, source: 'REALTIME'
};
const base = '/financial/open-finance/accounts';
const user = () => userEvent.setup();
function load(links: OpenFinanceLink[], enabled = true, connections?: OpenFinanceConnection[]) {
  vi.mocked(api.get).mockImplementation(async url => {
    if (url === '/financial/accounts') return { data: accounts };
    if (url === '/financial/open-finance/links') return { data: { enabled, links, connections } };
    throw new Error('Consulta inesperada');
  });
}

describe('Open Finance em Contas', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.companyId = 10;
    load([]);
  });

  it('cadastra duas conexões por itemId, sem duplicar, importar ou vincular automaticamente', async () => {
    const u = user();
    load([], true, []);
    const bank = { id: 21, bankName: 'Nubank', linkedCount: 0 };
    const caixa = { id: 22, bankName: 'Caixa Econômica Federal', linkedCount: 0 };
    const id1 = '99a365fb-3f95-4452-a5fb-4ca08596c6af';
    const id2 = 'de88aa83-35ed-4077-8b1e-72e54a7cc31c';
    vi.mocked(api.post).mockResolvedValueOnce({ data: bank })
      .mockResolvedValueOnce({ data: caixa }).mockResolvedValueOnce({ data: bank });
    render(<AccountsPage />);
    await u.click(await screen.findByText('Open Finance'));
    const registry = within(screen.getByRole('region', { name: 'Conexões do Passport' }));
    const add = registry.getByRole('button', { name: 'Adicionar conexão' });
    expect(screen.getAllByRole('button', { name: 'Vincular conta' })[0]).toBeDisabled();
    await u.click(add);
    const input = registry.getByLabelText('itemId da conexão');
    expect(input).toHaveFocus();
    expect(registry.getByRole('link', { name: 'Pluggy Passport' })).toHaveAttribute('href', 'https://passport.pluggy.ai/acesso-api');
    await u.paste('texto-invalido');
    await u.click(registry.getByRole('button', { name: 'Cadastrar conexão' }));
    expect(registry.getByRole('alert')).toHaveTextContent('Identificador inválido');
    expect(api.post).not.toHaveBeenCalled();
    await u.keyboard('{Escape}');
    expect(add).toHaveFocus();
    for (const itemId of [id1, id2, id1]) {
      await u.click(add);
      await u.paste(' ' + itemId + ' ');
      await u.click(registry.getByRole('button', { name: 'Cadastrar conexão' }));
      expect(api.post).toHaveBeenLastCalledWith('/financial/open-finance/connections', { itemId }, expect.anything());
      expect(registry.queryByRole('textbox')).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(itemId);
    }
    expect(registry.getAllByRole('listitem')).toHaveLength(2);
    expect(registry.getByText('Caixa Econômica Federal')).toBeVisible();
    expect(registry.getByText('Nubank')).toBeVisible();
    expect(registry.getByRole('status')).toHaveTextContent('já está cadastrado');
    expect(api.post).toHaveBeenCalledTimes(3);
    expect(screen.getAllByRole('button', { name: 'Vincular conta' })[0]).toBeEnabled();
  });

  it('mostra falha parcial, usa outro banco e mantém as contagens independentes ao vincular e desvincular', async () => {
    const u = user();
    load([ { ...second, connectionId: 12 } ], true, [
      { id: 11, bankName: 'Nubank', linkedCount: 0 }, { id: 12, bankName: 'Inter', linkedCount: 1 }
    ]);
    const option = { name: 'Conta PF', bankName: 'Nubank', type: 'CHECKING', maskedNumber: '••0197', key: 'conta', linked: false };
    vi.mocked(api.post).mockResolvedValueOnce({ data: { accounts: [option], unavailable: ['Inter'] } })
      .mockResolvedValueOnce({ data: { ...first, connectionId: 11 } });
    vi.mocked(api.delete).mockResolvedValueOnce({ data: { ok: true } });
    render(<AccountsPage />);
    await u.click(await screen.findByText('Open Finance'));
    const registry = within(screen.getByRole('region', { name: 'Conexões do Passport' }));
    const main = within(screen.getByRole('region', { name: 'Open Finance de Principal' }));
    await u.click(main.getByRole('button', { name: 'Vincular conta' }));
    expect(main.getByText(/Não foi possível consultar Inter/)).toBeVisible();
    expect(registry.getByRole('button', { name: 'Adicionar conexão' })).toBeDisabled();
    await u.selectOptions(main.getByRole('combobox'), 'conta');
    await u.click(main.getByRole('button', { name: 'Confirmar vínculo' }));
    expect(registry.getAllByText('1 vínculo')).toHaveLength(2);
    expect(registry.queryByRole('button', { name: /Remover conexão/ })).not.toBeInTheDocument();
    await u.click(main.getByRole('button', { name: 'Desvincular' }));
    await u.click(main.getByRole('button', { name: 'Confirmar desvínculo' }));
    expect(registry.getByRole('button', { name: 'Remover conexão de Nubank' })).toBeEnabled();
    expect(registry.getByText('1 vínculo')).toBeVisible();
  });

  it('só remove após confirmação e preserva a conexão quando o servidor rejeita a remoção', async () => {
    const u = user();
    load([], true, [{ id: 21, bankName: 'Nubank', linkedCount: 0 }]);
    vi.mocked(api.delete).mockRejectedValueOnce({ response: { status: 409, data: { error: 'Conexão em uso.' } } })
      .mockResolvedValueOnce({ data: { ok: true } });
    render(<AccountsPage />);
    await u.click(await screen.findByText('Open Finance'));
    const registry = within(screen.getByRole('region', { name: 'Conexões do Passport' }));
    const remove = registry.getByRole('button', { name: 'Remover conexão de Nubank' });
    await u.click(remove);
    expect(registry.getByRole('button', { name: 'Cancelar' })).toHaveFocus();
    await u.keyboard('{Escape}');
    expect(remove).toHaveFocus();
    expect(api.delete).not.toHaveBeenCalled();
    await u.click(remove);
    const confirm = registry.getByRole('button', { name: 'Confirmar remoção' });
    await u.click(confirm);
    expect(registry.getByRole('alert')).toHaveTextContent('Conexão em uso.');
    expect(remove).toBeInTheDocument();
    await u.click(confirm);
    expect(api.delete).toHaveBeenCalledWith('/financial/open-finance/connections/21', expect.anything());
    expect(remove).not.toBeInTheDocument();
    expect(registry.getByRole('button', { name: 'Adicionar conexão' })).toHaveFocus();
  });

  it('busca contas externas só por clique, exige seleção e confirmação e permite cancelar o desvínculo', async () => {
    const u = user();
    const option = { name: 'Conta PF', bankName: 'Nubank', type: 'CHECKING', maskedNumber: '••0197', key: 'outra', linked: true };
    vi.mocked(api.post).mockResolvedValueOnce({ data: { accounts: [option, { ...option, linked: false, key: 'nova', bankName: 'Banco A' }] } })
      .mockResolvedValueOnce({ data: first });
    vi.mocked(api.delete).mockResolvedValueOnce({ data: { ok: true } });
    render(<AccountsPage />);
    await u.click(await screen.findByText('Open Finance'));
    expect(screen.getAllByRole('button', { name: 'Vincular conta' })).toHaveLength(2);
    expect(api.post).not.toHaveBeenCalled();
    const main = within(screen.getByRole('region', { name: 'Open Finance de Principal' }));
    await u.click(main.getByRole('button', { name: 'Vincular conta' }));
    expect(api.post).toHaveBeenCalledWith(`${base}/1/options`, {}, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const select = await main.findByRole('combobox', { name: 'Conta do Open Finance' });
    expect(select).toHaveFocus();
    expect(main.getByRole('option', { name: /já vinculada/ })).toBeDisabled();
    const confirm = main.getByRole('button', { name: 'Confirmar vínculo' });
    expect(confirm).toBeDisabled();
    await u.selectOptions(select, 'nova');
    expect(main.getByText(/permissão para conciliar/)).toBeVisible();
    expect(api.post).toHaveBeenCalledTimes(1);
    await u.click(confirm);
    expect(api.post).toHaveBeenCalledWith(`${base}/1/link`, { key: 'nova' }, expect.anything());
    expect(await main.findByText(/Nubank ••0197/)).toBeVisible();
    await u.click(main.getByRole('button', { name: 'Desvincular' }));
    await u.keyboard('{Escape}');
    expect(api.delete).not.toHaveBeenCalled();
    await u.click(main.getByRole('button', { name: 'Desvincular' }));
    await u.click(main.getByRole('button', { name: 'Confirmar desvínculo' }));
    expect(api.delete).toHaveBeenCalledWith(`${base}/1/link`, expect.anything());
    expect(await main.findByRole('button', { name: 'Vincular conta' })).toBeVisible();
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it('consulta saldos sob demanda, distingue o cache e mantém a outra comparação se um banco falhar', async () => {
    const u = user();
    load([first, second, { ...second, accountId: 3 }]);
    vi.mocked(api.post).mockResolvedValueOnce({ data: balance }).mockRejectedValueOnce({ response: { data: { error: 'Banco indisponível.' } } })
      .mockResolvedValueOnce({ data: { ...balance, source: 'CACHED', updatedAt: null, cashBalance: '250.15', difference: '0.00' } });
    render(<AccountsPage />);
    await u.click(await screen.findByText('Open Finance'));
    expect(api.post).not.toHaveBeenCalled();
    await u.click(screen.getByRole('button', { name: 'Consultar todos os saldos' }));
    expect(vi.mocked(api.post).mock.calls.map(([url]) => url)).toEqual([`${base}/1/balance`, `${base}/2/balance`]);
    const main = within(screen.getByRole('region', { name: 'Open Finance de Principal' }));
    expect(await main.findByText('Consulta direta ao banco')).toBeVisible();
    expect(main.getByText(/-R\$\s49,85/)).toBeVisible();
    expect(main.getByText(/Atualização do banco em 30\/10\/2026/)).toBeVisible();
    expect(main.getByText(/Consulta em 31\/10\/2026/)).toBeVisible();
    const reserve = within(screen.getByRole('region', { name: 'Open Finance de Reserva' }));
    expect(reserve.getByRole('alert')).toHaveTextContent('Banco indisponível.');
    await u.click(reserve.getByRole('button', { name: 'Consultar saldo' }));
    expect(await reserve.findByText('Último saldo salvo pela Pluggy')).toBeVisible();
    expect(reserve.queryByRole('alert')).not.toBeInTheDocument();
    expect(reserve.getByText(/saldo do Cash mudou/)).toBeVisible();
    expect(main.getByText(/-R\$\s49,85/)).toBeVisible();
    expect(api.post).toHaveBeenCalledTimes(3);
  });

  it('limpa vínculos ao mudar de espaço e descarta a resposta antiga', async () => {
    const u = user();
    load([first]);
    let resolve!: (x: { data: OpenFinanceBalance }) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const { rerender } = render(<AccountsPage />);
    await u.click(await screen.findByText('Open Finance'));
    await u.click(screen.getByRole('button', { name: 'Consultar saldo' }));
    const signal = vi.mocked(api.post).mock.calls[0][2]?.signal;
    load([], false);
    auth.companyId = 11;
    rerender(<AccountsPage />);
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve({ data: balance }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(4));
    expect(screen.queryByText('Open Finance')).not.toBeInTheDocument();
    expect(screen.queryByText(/Nubank/)).not.toBeInTheDocument();
    expect(screen.queryByText(/250,15/)).not.toBeInTheDocument();
  });

  it('mantém a tela de contas normal quando a API ainda não está disponível', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: accounts }).mockRejectedValueOnce({ response: { status: 404 } });
    render(<AccountsPage />);
    await screen.findByText('Principal');
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Open Finance')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });
});
