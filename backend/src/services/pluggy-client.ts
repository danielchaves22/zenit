import { z } from 'zod';
import { statementMoney } from './bank-statement-parser';

type Config = { clientId: string; clientSecret: string; itemIds: string[] };

export type PluggyAccount = {
  id: string; itemId: string; name: string; number: string | null;
  bankCode: string | null; bankName: string; type: 'CHECKING' | 'SAVINGS'; currency: string;
};
export type PluggyBalance = {
  amount: string; updatedAt: string | null; source: 'REALTIME' | 'CACHED';
  blocked: string | null; invested: string | null;
};
export type PluggyMovement = {
  id: string; providerId: string | null; date: string; amount: string; description: string;
  descriptionRaw: string | null; categoryId: string | null; category: string | null;
  merchant: string | null; operationType: string | null; balance: string | null;
};

export class PluggyError extends Error {}
const invalidResponse = () => new PluggyError('A Pluggy retornou dados inconsistentes. Tente novamente antes de importar.');
const unauthorized = () => new PluggyError('Acesso indisponível. Verifique a conexão e as permissões no Pluggy Passport.');
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,150}$/);
const instant = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const money = z.union([z.number().finite(), z.string()]).transform(String)
  .pipe(z.string().regex(/^-?\d{1,13}(?:\.\d{1,2})?$/)).transform(s => statementMoney(s));
const optionalText = z.string().nullish();
const product = z.object({ isUpdated: z.boolean().optional() }).nullish();
const itemSchema = z.object({
  id, status: z.string(), consentExpiresAt: instant.nullish(), products: z.array(z.string()).nullish(),
  connector: z.object({ name: z.string().trim().min(1), isOpenFinance: z.boolean().optional() }),
  statusDetail: z.object({ accounts: product, transactions: product }).nullish()
});
const accountSchema = z.object({
  id, itemId: id, type: z.string(), subtype: z.string(), currencyCode: z.string(),
  name: z.string(), number: optionalText, updatedAt: instant.nullish(), balance: money.nullish(),
  bankData: z.object({
    transferNumber: optionalText, blockedBalance: money.nullish(), automaticallyInvestedBalance: money.nullish()
  }).nullish()
});
const accountsPage = z.object({
  page: z.number().int().positive(), totalPages: z.number().int().min(0).max(50),
  results: z.array(accountSchema).max(500)
});
const balanceSchema = z.object({
  balance: money, currencyCode: z.literal('BRL'), updateDateTime: instant.nullish(),
  blockedBalance: money.nullish(), automaticallyInvestedBalance: money.nullish()
});
const transactionsPage = z.object({
  next: z.string().max(4096).nullable(),
  results: z.array(z.object({
    id, accountId: id, status: z.enum(['PENDING', 'POSTED']), currencyCode: z.string(),
    date: z.string().date().or(instant), amount: money, balance: money.nullish(),
    description: z.string(), descriptionRaw: optionalText, providerId: optionalText,
    category: optionalText, categoryId: optionalText, operationType: optionalText,
    merchant: z.object({ name: optionalText, businessName: optionalText }).nullish()
  })).max(500)
});

type Account = z.infer<typeof accountSchema>;
function accountType(account: Account): PluggyAccount['type'] | null {
  if (account.type !== 'BANK' || account.currencyCode !== 'BRL') return null;
  if (account.subtype === 'CHECKING_ACCOUNT') return 'CHECKING';
  if (account.subtype === 'SAVINGS_ACCOUNT') return 'SAVINGS';
  return null;
}

function institution(account: Account, connector: string) {
  // Only the three-part transfer number includes COMPE. A branch alone is not a bank code.
  const compe = account.bankData?.transferNumber?.match(/^(\d{3})\/[^/]+\/[^/]+$/)?.[1];
  const known = /\b(nubank|nu pagamentos)\b/i.test(connector) ? '260'
    : /\bbradesco\b/i.test(connector) ? '237' : /\bcaixa(?: econ[oô]mica)?\b/i.test(connector) ? '104' : null;
  if (known && compe && known !== compe) throw invalidResponse();
  const bankCode = compe ?? known;
  const bankName = bankCode === '260' ? 'Nubank' : bankCode === '237' ? 'Bradesco' :
    bankCode === '104' ? 'Caixa Econômica Federal' : connector;
  return { bankCode, bankName };
}

// Keep plain dates intact. Pluggy timestamps are instants, reported in UTC.
const brazilDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
function postingDate(date: string) {
  return date.length === 10 ? date : brazilDate.format(new Date(date));
}

class UnsupportedBalance extends PluggyError {}

async function request<T extends z.ZodTypeAny>(path: string, schema: T, init: RequestInit): Promise<z.output<T>> {
  try {
    const response = await fetch('https://api.pluggy.ai' + path, {
      ...init, signal: AbortSignal.timeout(15_000), redirect: 'error'
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw unauthorized();
      if (response.status === 429 || response.status === 423) {
        throw new PluggyError('Limite de consultas atingido. Aguarde antes de consultar novamente.');
      }
      if (path.endsWith('/balance') && [400, 404, 405, 501].includes(response.status)) {
        const body = await response.json().catch(() => null);
        if ([405, 501].includes(response.status) || ['BALANCE_NOT_FOUND', 'BALANCE_NOT_SUPPORTED', 'NOT_SUPPORTED'].includes(body?.codeDescription)) {
          throw new UnsupportedBalance('A consulta de saldo em tempo real não está disponível.');
        }
      }
      if (response.status === 404) throw unauthorized();
      throw new PluggyError('A Pluggy não conseguiu concluir a consulta. Tente novamente mais tarde.');
    }
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) throw invalidResponse();
    return parsed.data;
  } catch (error) {
    // Do not propagate provider responses, connection identifiers or request headers.
    if (error instanceof PluggyError) throw error;
    throw new PluggyError('Falha na comunicação com a Pluggy. Tente novamente.');
  }
}

export class PluggyClient {
  readonly #config: Config;
  constructor(config: Config) {
    if (!config.clientId || !config.clientSecret || !config.itemIds.length || config.itemIds.some(v => !id.safeParse(v).success)) {
      throw new PluggyError('Verifique a configuração do Pluggy Passport.');
    }
    this.#config = { ...config, itemIds: Array.from(new Set(config.itemIds)) };
  }

  // One authorization per explicit operation, shared by all pages. No global credentials.
  private async authorize() {
    const { clientId, clientSecret } = this.#config;
    const { apiKey } = await request('/auth', z.object({ apiKey: z.string().min(1) }), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, clientSecret })
    });
    return { 'X-API-KEY': apiKey };
  }

  private async item(itemId: string, headers: HeadersInit) {
    if (!this.#config.itemIds.includes(itemId)) throw unauthorized();
    const item = await request(`/items/${itemId}`, itemSchema, { headers });
    if (item.id !== itemId || item.status === 'LOGIN_ERROR' || (item.products && !item.products.includes('ACCOUNTS')) ||
        (item.consentExpiresAt && Date.parse(item.consentExpiresAt) <= Date.now())) throw unauthorized();
    if (item.status !== 'UPDATED' || item.statusDetail?.accounts?.isUpdated === false) {
      throw new PluggyError('A conexão não está atualizada. Confira a situação no Pluggy Passport.');
    }
    return item;
  }

  private async account(accountId: string, expectedItemId?: string) {
    if (!id.safeParse(accountId).success || (expectedItemId !== undefined && !this.#config.itemIds.includes(expectedItemId))) {
      throw unauthorized();
    }
    const headers = await this.authorize();
    const account = await request(`/accounts/${accountId}`, accountSchema, { headers });
    if (account.id !== accountId || !accountType(account) ||
        (expectedItemId !== undefined && account.itemId !== expectedItemId)) throw unauthorized();
    const item = await this.item(account.itemId, headers);
    return { headers, account, item };
  }

  async listAccounts(): Promise<PluggyAccount[]> {
    const headers = await this.authorize();
    const accounts: PluggyAccount[] = [];
    for (const itemId of this.#config.itemIds) {
      const item = await this.item(itemId, headers);
      for (let page = 1; ; page++) {
        const query = new URLSearchParams({ itemId, type: 'BANK', page: String(page), pageSize: '500' });
        const data = await request(`/accounts?${query}`, accountsPage, { headers });
        if (data.page !== page) throw invalidResponse();
        for (const account of data.results) {
          if (account.itemId !== itemId) throw invalidResponse();
          const type = accountType(account);
          if (!type) continue;
          accounts.push({ id: account.id, itemId, name: account.name, number: account.number ?? null,
            type, currency: account.currencyCode, ...institution(account, item.connector.name) });
        }
        if (page >= data.totalPages) break;
      }
    }
    return accounts;
  }

  async getBalance(accountId: string, expectedItemId?: string): Promise<PluggyBalance> {
    const { account, headers, item } = await this.account(accountId, expectedItemId);
    // Passport can expose a proxy item. The live endpoint requires an Open Finance connector.
    if (item.connector.isOpenFinance !== false) {
      try {
        const current = await request(`/accounts/${accountId}/balance`, balanceSchema, { headers });
        return { amount: current.balance, updatedAt: current.updateDateTime ?? null, source: 'REALTIME',
          blocked: current.blockedBalance ?? null, invested: current.automaticallyInvestedBalance ?? null };
      } catch (error) {
        if (!(error instanceof UnsupportedBalance)) throw error;
      }
    }
    if (account.balance == null) throw new PluggyError('A instituição não informou o saldo desta conta.');
    return { amount: account.balance, updatedAt: account.updatedAt ?? null, source: 'CACHED',
      blocked: account.bankData?.blockedBalance ?? null, invested: account.bankData?.automaticallyInvestedBalance ?? null };
  }

  async getTransactions(accountId: string, month: string, expectedItemId?: string): Promise<PluggyMovement[]> {
    if (!/^(?:20\d\d|21\d\d|2200)-(?:0[1-9]|1[0-2])$/.test(month)) throw new PluggyError('Mês inválido.');
    const { headers, item } = await this.account(accountId, expectedItemId);
    if (item.products && !item.products.includes('TRANSACTIONS')) throw unauthorized();
    if (item.statusDetail?.transactions?.isUpdated === false) {
      throw new PluggyError('O extrato está desatualizado. Confira a conexão no Pluggy Passport.');
    }
    const [year, monthNumber] = month.split('-').map(Number);
    // Include the next UTC day to cover the last local evening, then keep only the selected month.
    const dateTo = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
    const query = new URLSearchParams({ accountId, dateFrom: month + '-01', dateTo });
    const cursors = new Set<string>();
    const movements = new Map<string, PluggyMovement>();
    for (;;) {
      const page = await request(`/v2/transactions?${query}`, transactionsPage, { headers });
      for (const row of page.results) {
        if (row.accountId !== accountId) throw invalidResponse();
        const date = postingDate(row.date);
        if (row.status !== 'POSTED' || !date.startsWith(month)) continue;
        if (row.currencyCode !== 'BRL' || movements.has(row.id)) throw invalidResponse();
        movements.set(row.id, { id: row.id, providerId: row.providerId ?? null, date,
          amount: row.amount, description: row.description, descriptionRaw: row.descriptionRaw ?? null,
          categoryId: row.categoryId ?? null, category: row.category ?? null, operationType: row.operationType ?? null,
          merchant: row.merchant?.name ?? row.merchant?.businessName ?? null, balance: row.balance ?? null });
      }
      if (page.next === null) break;
      // Only copy the cursor. Neither the host, account nor the date range can be changed by a response.
      const after = new URLSearchParams(page.next).get('after');
      if (!after || cursors.has(after) || cursors.size >= 49) throw invalidResponse();
      cursors.add(after);
      query.set('after', after);
    }
    return Array.from(movements.values());
  }
}
