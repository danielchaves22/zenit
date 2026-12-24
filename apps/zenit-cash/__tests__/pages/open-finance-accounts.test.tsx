import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AccountsPage from '@/pages/financial/accounts';
import api from '@/lib/api';
import type { OpenFinanceBalance, OpenFinanceLink } from '@/lib/open-finance';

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
function load(links: OpenFinanceLink[], enabled = true) {
  vi.mocked(api.get).mockImplementation(async url => {
    if (url === '/financial/accounts') return { data: accounts };
    if (url === '/financial/open-finance/links') return { data: { enabled, links } };
    throw new Error('Consulta inesperada');
  });
}

describe('Open Finance em Contas', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.companyId = 10;
    load([]);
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
