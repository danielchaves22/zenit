import { PluggyClient, PluggyError } from '../../src/services/pluggy-client';

const config = { clientId: 'demo-id', clientSecret: 'demo-secret', itemIds: ['item-1'] };
const access = { apiKey: 'test-token' };
const account = {
  id: 'account-1', itemId: 'item-1', name: 'Conta', number: '12345-6',
  type: 'BANK', subtype: 'CHECKING_ACCOUNT', currencyCode: 'BRL',
  balance: 82.51, updatedAt: '2026-12-11T08:00:00Z'
};
const item = { id: account.itemId, status: 'UPDATED', connector: { name: 'Nubank', isOpenFinance: true } };
const charge = {
  id: 'tx-1', accountId: account.id, description: 'PADARIA', amount: -17.49,
  date: '2026-12-10T10:00:00Z', status: 'POSTED', currencyCode: 'BRL'
};
const client = new PluggyClient(config);
const base = 'https://api.pluggy.ai';
let http: jest.SpiedFunction<typeof fetch>;

function answer(body: unknown, status = 200) {
  http.mockResolvedValueOnce(Response.json(body, { status }));
}

function allowAccount() {
  answer(access);
  answer(account);
  answer(item);
}

describe('Pluggy Passport (simulado)', () => {
  beforeEach(() => {
    // Never send real requests, even when a mock is missing.
    http = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'));
  });
  afterEach(() => jest.restoreAllMocks());

  it('autentica uma vez e lista contas BRL de cada conexão autorizada, sem expor dados do titular', async () => {
    answer(access);
    answer(item);
    answer({ page: 1, totalPages: 2, results: [
      { ...account, owner: 'Titular', taxNumber: 'oculto' },
      { ...account, id: 'card', type: 'CREDIT', subtype: 'CREDIT_CARD' },
      { ...account, id: 'foreign', currencyCode: 'USD' }
    ] });
    answer({ page: 2, totalPages: 2, results: [{ ...account, id: 'savings', subtype: 'SAVINGS_ACCOUNT' }] });
    answer({ ...item, id: 'item-2', connector: { name: 'Meu Pluggy', isOpenFinance: false } });
    answer({ page: 1, totalPages: 1, results: [
      { ...account, id: 'another', itemId: 'item-2', bankData: { transferNumber: '237/0001/12345-6' } }
    ] });
    const connection = new PluggyClient({ ...config, itemIds: ['item-1', 'item-2'] });
    const accounts = await connection.listAccounts();
    expect(accounts).toHaveLength(3);
    expect(accounts[0]).toEqual({ id: account.id, itemId: item.id, name: account.name, number: '12345-6',
      bankName: 'Nubank', bankCode: '260', type: 'CHECKING', currency: 'BRL' });
    expect(accounts[1]).toMatchObject({ id: 'savings', type: 'SAVINGS' });
    expect(accounts[2]).toMatchObject({ itemId: 'item-2', bankName: 'Bradesco', bankCode: '237' });
    expect(http).toHaveBeenCalledTimes(6);
    expect(http).toHaveBeenNthCalledWith(1, base + '/auth', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ clientId: config.clientId, clientSecret: config.clientSecret })
    }));
    expect(http.mock.calls[3][0]).toContain('page=2');
    for (const [url, init] of http.mock.calls.slice(1)) {
      expect(String(url).startsWith(base + '/')).toBe(true);
      expect(init).toMatchObject({ headers: { 'X-API-KEY': access.apiKey }, redirect: 'error', signal: expect.any(AbortSignal) });
      expect(init?.body).toBeUndefined();
    }
  });

  it.each([
    ['Caixa Econômica Federal', null],
    ['Meu Pluggy', '104/0001/12345-6']
  ])('reconhece a Caixa pelo conector ou pelo código de transferência (%s)', async (name, transferNumber) => {
    answer(access);
    answer({ ...item, connector: { name } });
    answer({ page: 1, totalPages: 1, results: [{ ...account, bankData: { transferNumber } }] });
    await expect(client.listAccounts()).resolves.toEqual([
      expect.objectContaining({ bankCode: '104', bankName: 'Caixa Econômica Federal' })
    ]);
  });

  it('confere a identidade da conta retornada antes de consultar saldo ou movimentações', async () => {
    answer(access);
    answer({ ...account, itemId: 'outro' });
    await expect(client.getBalance(account.id)).rejects.toThrow('permissões');
    expect(http).toHaveBeenCalledTimes(2);
    answer(access);
    answer({ ...account, id: 'troca' });
    await expect(client.getTransactions(account.id, '2026-12')).rejects.toThrow('permissões');
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('rejeita identificadores de caminho e mês inválidos sem chamadas externas', async () => {
    await expect(client.getBalance('../accounts')).rejects.toThrow(PluggyError);
    await expect(client.getTransactions(account.id, '2026-13')).rejects.toThrow(PluggyError);
    await expect(client.getBalance(account.id, 'removido')).rejects.toThrow(PluggyError);
    expect(() => new PluggyClient({ ...config, itemIds: [''] })).toThrow(PluggyError);
    expect(http).not.toHaveBeenCalled();
  });

  it('não permite trocar o item do vínculo por outra conexão também autorizada', async () => {
    const other = new PluggyClient({ ...config, itemIds: ['item-1', 'item-2'] });
    answer(access);
    answer(account);
    await expect(other.getTransactions(account.id, '2026-12', 'item-2')).rejects.toThrow('permissões');
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('mantém os segredos fora da serialização e de erros HTTP de baixo nível', async () => {
    expect(JSON.stringify(client)).not.toContain(config.clientSecret);
    http.mockRejectedValueOnce(new Error(config.clientSecret));
    await expect(client.listAccounts()).rejects.toThrow(/^Falha na comunicação com a Pluggy. Tente novamente\.$/);
  });

  it.each([
    { status: 'LOGIN_ERROR' },
    { products: ['ACCOUNTS'] },
    { consentExpiresAt: '2020-01-01T00:00:00Z' },
    { statusDetail: { transactions: { isUpdated: false } } }
  ])('impede a leitura após expiração ou falha da conexão (%j)', async partial => {
    answer(access);
    answer(account);
    answer({ ...item, ...partial });
    await expect(client.getTransactions(account.id, '2026-12')).rejects.toThrow(PluggyError);
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('informa saldo disponível, horário do banco e campos auxiliares sem somar nem duplicar valores', async () => {
    allowAccount();
    answer({ currencyCode: 'BRL', balance: 25.1, updateDateTime: '2026-12-12T01:55:10Z',
      closingBalance: 30.1, blockedBalance: 5, automaticallyInvestedBalance: 10 });
    expect(await client.getBalance(account.id)).toEqual({
      amount: '25.10', updatedAt: '2026-12-12T01:55:10Z', source: 'REALTIME', blocked: '5.00', invested: '10.00'
    });
    expect(http.mock.calls[3][0]).toBe(base + '/accounts/account-1/balance');
  });

  it('identifica o saldo armazenado em conector proxy ou sem suporte para consulta em tempo real', async () => {
    const cached = { amount: '82.51', updatedAt: account.updatedAt, source: 'CACHED', blocked: null, invested: null };
    answer(access);
    answer(account);
    answer({ ...item, connector: { id: 200, name: 'MeuPluggy', isOpenFinance: false },
      products: ['ACCOUNTS', 'TRANSACTIONS'], executionStatus: 'SUCCESS', statusDetail: null, consentExpiresAt: null });
    expect(await client.getBalance(account.id)).toEqual(cached);
    expect(http).toHaveBeenCalledTimes(3);
    allowAccount();
    answer({ codeDescription: 'BALANCE_NOT_FOUND' }, 404);
    expect(await client.getBalance(account.id)).toEqual(cached);
  });

  it.each([401, 403, 404, 429, 500])('não encobre erro HTTP %i com saldo em cache nem repassa detalhes confidenciais', async status => {
    allowAccount();
    answer({ codeDescription: 'BALANCE_CONSENT_ERROR', message: config.clientSecret }, status);
    await expect(client.getBalance(account.id)).rejects.toThrow(/^(Acesso indisponível|Limite de consultas|A Pluggy não conseguiu)/);
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('pagina por cursor v2, conserva o recorte local, a origem e o sinal e ignora agendamentos', async () => {
    allowAccount();
    answer({ next: '?accountId=account-1&after=abc%2B%2F%3D', results: [
      { ...charge, id: 'later', date: '2027-01-01T03:00:00Z' },
      { ...charge, id: 'last', date: '2027-01-01T02:59:59Z', providerId: 'of-123', descriptionRaw: 'PIX - PADARIA',
        balance: 0, operationType: 'PIX', categoryId: '001', category: 'Alimentação', merchant: { name: 'Padaria' } },
      { ...charge, id: 'pending', status: 'PENDING' }
    ] });
    answer({ next: null, results: [
      { ...charge, amount: 123, date: '2026-12-01' },
      { ...charge, id: 'earlier', date: '2026-12-01T01:00:00Z' }
    ] });
    expect(await client.getTransactions(account.id, '2026-12')).toEqual([
      { id: 'last', date: '2026-12-31', providerId: 'of-123', amount: '-17.49', description: 'PADARIA',
        descriptionRaw: 'PIX - PADARIA', categoryId: '001', category: 'Alimentação', merchant: 'Padaria',
        operationType: 'PIX', balance: '0.00' },
      { id: 'tx-1', date: '2026-12-01', providerId: null, amount: '123.00', description: 'PADARIA',
        descriptionRaw: null, categoryId: null, category: null, merchant: null, operationType: null, balance: null }
    ]);
    const second = new URL(String(http.mock.calls[4][0]));
    expect(second.origin + second.pathname).toBe(base + '/v2/transactions');
    expect(Object.fromEntries(second.searchParams)).toEqual({
      accountId: account.id, dateFrom: '2026-12-01', dateTo: '2027-01-01', after: 'abc+/='
    });
  });

  it.each([
    { ...charge, accountId: 'alheia' }, { ...charge, amount: 0.003 }, { ...charge, date: '2026-02-30' },
    { ...charge, currencyCode: 'USD' }
  ])('rejeita uma página inconsistente por inteiro (%j)', async row => {
    allowAccount();
    answer({ results: [charge, { ...row, id: 'another-row' }], next: null });
    await expect(client.getTransactions(account.id, '2026-12')).rejects.toThrow('inconsistentes');
  });

  it('interrompe a leitura caso a Pluggy repita o cursor sem trocar conta, filtros ou endereço', async () => {
    allowAccount();
    const page = { next: '?accountId=other&after=repeat', results: [] };
    answer(page);
    answer(page);
    await expect(client.getTransactions(account.id, '2026-12')).rejects.toThrow('inconsistentes');
    expect(http.mock.calls[4][0]).toMatch(/^https:\/\/api\.pluggy\.ai\/v2\/transactions\?accountId=account-1&/);
    expect(http).toHaveBeenCalledTimes(5);
  });
});
