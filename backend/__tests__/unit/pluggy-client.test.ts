import { PluggyClient, PluggyError } from '../../src/services/pluggy-client';

const config = { clientId: 'demo-id', clientSecret: 'demo-secret', itemIds: ['item-1'] };
const access = { apiKey: 'test-token' };
const account = {
  id: 'account-1', itemId: 'item-1', name: 'Conta', number: '12345-6',
  type: 'BANK', subtype: 'CHECKING_ACCOUNT', currencyCode: 'BRL',
  balance: 82.51, updatedAt: '2026-12-11T08:00:00Z'
};
const item = { id: account.itemId, status: 'UPDATED', connector: { name: 'Nubank', isOpenFinance: true } };
const card = { ...account, id: 'card-1', type: 'CREDIT', subtype: 'CREDIT_CARD', number: '4321' };
const bill = { id: 'bill-1', totalAmount: 199.73, totalAmountCurrencyCode: 'BRL', dueDate: '2026-12-15T00:00:00' };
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

function allowCard() {
  answer(access);
  answer(card);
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

  describe('cartões de crédito', () => {
    const purchase = {
      ...charge, accountId: card.id, amount: 19.90, type: 'DEBIT',
      creditCardMetadata: { billId: bill.id, installmentNumber: 3, totalInstallments: 5, purchaseDate: '2026-09-12' }
    };
    const selected = () => client.getCardStatement(card.id, item.id, b => b.id === bill.id);
    const bills = (partial = {}) => answer({ page: 1, totalPages: 1, results: [{ ...bill, ...partial }] });

    it('separa os cartões das contas bancárias, respeitando produto, subtipo e moeda', async () => {
      for (const [product, expected] of [
        ['CREDIT', [card.id]], ['BANK', [account.id]], ['ALL', [account.id, card.id]]
      ] as const) {
        answer(access);
        answer(item);
        answer({ page: 1, totalPages: 1, results: [
          account, card, { ...card, id: 'loan', subtype: 'LOAN' }, { ...card, id: 'us', currencyCode: 'USD' }
        ] });
        expect((await client.listAccounts(product)).map(a => a.id)).toEqual(expected);
        const url = new URL(String(http.mock.calls[http.mock.calls.length - 1][0]));
        expect(url.searchParams.get('type')).toBe(product === 'ALL' ? null : product);
      }
    });

    it('recusa trocar cartão por conta bancária ou por outra conexão', async () => {
      for (const wrong of [account, { ...card, itemId: 'wrong' }, { ...card, currencyCode: 'USD' }]) {
        answer(access);
        answer({ ...wrong, id: card.id });
        await expect(selected()).rejects.toThrow('permissões');
      }
      answer(access);
      answer(card);
      await expect(client.getBalance(card.id)).rejects.toThrow('permissões');
      answer(access);
      answer(card);
      await expect(client.getTransactions(card.id, '2026-12')).rejects.toThrow('permissões');
      expect(http).toHaveBeenCalledTimes(10);
    });

    it('pagina as faturas por conta, preserva o vencimento e mostra à parte os últimos 60 dias sem fatura', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-20T01:00:00Z'));
      try {
        allowCard();
        answer({ page: 1, totalPages: 2, total: 2, results: [{ ...bill, id: 'old', dueDate: '2026-11-15T00:00:00Z' }] });
        answer({ page: 2, totalPages: 2, total: 2, results: [bill] });
        const pending = { ...purchase, status: 'PENDING', creditCardMetadata: null };
        answer({ next: null, results: [
          purchase, pending, { ...pending, id: 'first', date: '2026-10-21' },
          { ...pending, id: 'old', date: '2026-10-20' }, { ...pending, id: 'future', date: '2026-12-20' }
        ] });
        const overview = await client.getCardStatement(card.id, item.id);
        expect(overview.bills).toEqual([
          { id: bill.id, dueDate: '2026-12-15', totalAmount: '199.73' },
          { id: 'old', dueDate: '2026-11-15', totalAmount: '199.73' }
        ]);
        expect(overview.movements.map(r => r.id)).toEqual([pending.id, 'first']);
        expect(http.mock.calls[4][0]).toBe(base + '/bills?accountId=card-1&page=2&pageSize=500');
        expect(http.mock.calls[5][0]).toBe(base + '/v2/transactions?accountId=card-1&dateFrom=2026-10-21&dateTo=2026-12-20');
      } finally {
        jest.useRealTimers();
      }
    });

    it('pagina por cursor e usa somente o billId efetivado, inclusive parcelas antigas e créditos', async () => {
      allowCard();
      bills();
      answer({ next: '?accountId=card-1&after=abc%2B%2F%3D', results: [
        { ...purchase, id: 'antiga', date: '2026-09-12' },
        { ...purchase, id: 'sem-fatura', creditCardMetadata: null },
        { ...purchase, id: 'outra', creditCardMetadata: { billId: 'outra' } },
        { ...purchase, id: 'pendente', status: 'PENDING' }
      ] });
      answer({ next: null, results: [
        { ...purchase, id: 'pgto', amount: -180.20, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA' },
        { ...purchase, id: 'internacional', amount: 1.00, currencyCode: 'USD', amountInAccountCurrency: 5.32 }
      ] });
      const { movements } = await selected();
      expect(movements).toEqual([
        expect.objectContaining({ id: 'antiga', amount: '19.90', installmentNumber: 3, totalInstallments: 5,
          status: 'POSTED', type: 'DEBIT', purchaseDate: '2026-09-12', billId: bill.id }),
        expect.objectContaining({ id: 'pgto', type: 'CREDIT', amount: '-180.20', operationType: 'PAGAMENTO_FATURA' }),
        expect.objectContaining({ id: 'internacional', amount: '5.32' })
      ]);
      expect(http.mock.calls[5][0]).toBe(base + '/v2/transactions?accountId=card-1&after=abc%2B%2F%3D');
    });

    it.each([
      [199.7299, '199.73'], [199.731, '199.73'], [1.005, '1.01'], ['-1.0050', '-1.01']
    ])('normaliza o total da fatura do Nubank em centavos (%s)', async (totalAmount, expected) => {
      allowCard();
      bills({ totalAmount });
      answer({ next: null, results: [purchase] });
      const statement = await selected();
      expect(statement.bills[0].totalAmount).toBe(expected);
      expect(statement.selected?.totalAmount).toBe(expected);
      expect(statement.movements[0].amount).toBe('19.90');
    });

    it('mantém a exigência de centavos inteiros para cada compra', async () => {
      allowCard();
      bills({ totalAmount: 199.7299 });
      answer({ next: null, results: [{ ...purchase, amount: 19.901 }] });
      await expect(selected()).rejects.toThrow('inconsistentes');
    });

    it('não lê movimentos se a seleção não existir nas faturas atuais', async () => {
      allowCard();
      bills({ id: 'other' });
      const result = await selected();
      expect(result.selected).toBeUndefined();
      expect(result.movements).toHaveLength(0);
      expect(http).toHaveBeenCalledTimes(4);
    });

    it.each([{ totalAmountCurrencyCode: 'USD' }, { dueDate: '2026-02-31' }, { accountId: 'other' },
      { totalAmount: '199,73' }, { totalAmount: '9999999999999.999' }])(
      'rejeita faturas inconsistentes (%j)', async partial => {
        allowCard();
        bills(partial);
        await expect(selected()).rejects.toThrow('inconsistentes');
      }
    );

    it.each([{ currencyCode: 'USD' }, { accountId: 'other' }, { id: purchase.id }])(
      'interrompe a leitura em caso de moeda sem conversão, conta incompatível ou duplicata (%j)', async partial => {
        allowCard();
        bills();
        answer({ next: null, results: [purchase, { ...purchase, id: 'outro', ...partial }] });
        await expect(selected()).rejects.toThrow(PluggyError);
      }
    );
  });
});
