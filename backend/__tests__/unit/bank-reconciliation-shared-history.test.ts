jest.mock('../../src/lib/prisma', () => ({ __esModule: true, default: {
  financialAccount: { findFirst: jest.fn() },
  bankStatementItem: { findMany: jest.fn(), count: jest.fn() },
  financialTransaction: { findMany: jest.fn(), count: jest.fn() },
  bankReconciliationGroup: { findMany: jest.fn() },
  bankMatchDecision: { findMany: jest.fn() }
} }));
jest.mock('../../src/services/user-financial-account-access.service', () => ({
  __esModule: true, default: { getUserAccessibleAccounts: jest.fn() }
}));
jest.mock('../../src/services/bank-reconciliation-ai.service', () => ({ suggestBankMatchByAi: jest.fn() }));
jest.mock('../../src/services/reconciliation-description-suggestion.service', () => ({
  ...jest.requireActual('../../src/services/reconciliation-description-suggestion.service'),
  loadConfirmedExpenseHistory: jest.fn(),
  loadReconciliationDescriptionSuggestions: jest.fn(),
  openFinanceSuggestion: jest.fn()
}));

import prisma from '../../src/lib/prisma';
import { logger } from '../../src/utils/logger';
import Service from '../../src/services/bank-reconciliation.service';
import { readBankFeedback } from '../../src/services/bank-reconciliation-feedback';
import { suggestBankMatchByAi } from '../../src/services/bank-reconciliation-ai.service';
import Access from '../../src/services/user-financial-account-access.service';
import {
  loadConfirmedExpenseHistory, loadReconciliationDescriptionSuggestions, openFinanceSuggestion
} from '../../src/services/reconciliation-description-suggestion.service';

const context = { accountId: 12, companyId: 3, userId: 8, role: 'USER' };
const month = '2026-12';
const item = { id: 44, identityKey: 'OF:example', description: 'Indigo', date: new Date('2026-12-05'), amount: '-19.00' };
const learned = {
  description: 'Estacionamento Catuaí', count: 6, total: 6, categoryId: 5, categoryCount: 5,
  reason: 'Descrição confirmada em 6 de 6 conciliações (cartões).', weight: 8
};
const shared = jest.mocked(loadConfirmedExpenseHistory);
const tx = (id: number, description: string) => ({
  id, description, amount: '19', date: new Date('2026-12-06'), updatedAt: item.date,
  status: 'COMPLETED', type: 'EXPENSE', fromAccountId: 12, toAccountId: null
});
const rows = [tx(1, 'Café'), tx(2, 'Estacionamento CATUAI')];
const suggest = () => Service.suggestCreateDescription(context, month, item.id);

describe('bank reconciliation uses cross-account expense history only as review evidence', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(prisma.financialAccount.findFirst).mockResolvedValue({ id: 12, type: 'CHECKING', purpose: 'GENERAL' } as any);
    jest.mocked(Access.getUserAccessibleAccounts).mockResolvedValue([12]);
    jest.mocked(prisma.bankStatementItem.findMany).mockResolvedValue([item] as any);
    jest.mocked(prisma.bankStatementItem.count).mockResolvedValue(1);
    jest.mocked(prisma.financialTransaction.findMany).mockResolvedValue(rows as any);
    jest.mocked(prisma.financialTransaction.count).mockResolvedValue(0);
    jest.mocked(prisma.bankReconciliationGroup.findMany).mockResolvedValue([]);
    jest.mocked(prisma.bankMatchDecision.findMany).mockResolvedValue([]);
    shared.mockResolvedValue(new Map([[item.description, learned]]));
  });

  it.each(['classic', 'guided'] as const)('reorders equal amounts one day away without changing keys, confidence or feedback (%s)', async strategy => {
    const search = () => Service.candidates(context, month, [item.id], false, strategy);
    shared.mockResolvedValueOnce(new Map());
    const before = (await search()).candidates;
    // Both rules give equal scores. Choose the second description regardless of the hash tie-breaker.
    const second = before[1].transactions[0];
    shared.mockResolvedValueOnce(new Map([[item.description, {
      ...learned, description: second.id === 2 ? learned.description : 'cafe'
    }]]));
    const after = (await search()).candidates;
    expect(after.map(row => row.key)).toEqual([before[1].key, before[0].key]);
    expect(after[0]).toMatchObject({
      historyReason: learned.reason, score: before[1].score, source: 'RULE', confidence: before[1].confidence
    });
    expect(after[0].confidence?.level).toBe('MEDIUM_LOW');
    expect(after[1].historyReason).toBeUndefined();
    const feedback = readBankFeedback(after[0].feedbackToken!, context, month, after[0].key);
    expect(JSON.stringify(feedback)).not.toContain(learned.reason);
    expect(suggestBankMatchByAi).not.toHaveBeenCalled();
  });

  it('queries history once per batch, skips credits and keeps the same-day expense first', async () => {
    const items = [item, { ...item, id: 45 }, { ...item, id: 46, amount: '19', description: 'Crédito' }];
    jest.mocked(prisma.bankStatementItem.findMany).mockResolvedValue(items as any);
    jest.mocked(prisma.financialTransaction.findMany).mockResolvedValue([{ ...rows[0], date: item.date }, rows[1]] as any);
    const batch = await Service.candidatesBatch(context, month, items.map(i => i.id));
    expect(shared).toHaveBeenCalledTimes(1);
    expect(shared).toHaveBeenCalledWith({ companyId: 3, userId: 8, sourceDescriptions: ['Indigo'] });
    expect(batch.results[0].candidates.map(row => row.transactions[0].id)).toEqual([1, 2]);
    expect(batch.results[0].candidates[1].historyReason).toBe(learned.reason);
    expect(batch.results[2].candidates).toEqual([]);
  });

  it('weights the evidence against proximity and never restores a rejected candidate', async () => {
    const search = async () => (await Service.candidates(context, month, [item.id])).candidates;
    jest.mocked(prisma.financialTransaction.findMany).mockResolvedValue([
      rows[0], { ...rows[1], date: new Date('2026-12-08') }
    ] as any);
    shared.mockResolvedValueOnce(new Map([[item.description, { ...learned, count: 2, total: 3, weight: 4 }]]));
    const weak = await search();
    expect(weak.map(row => row.transactions[0].id)).toEqual([1, 2]);
    const strong = await search();
    expect(strong.map(row => row.transactions[0].id)).toEqual([2, 1]);
    jest.mocked(prisma.bankMatchDecision.findMany).mockResolvedValue([{ contextKey: strong[0].key }] as any);
    expect((await search()).map(row => row.transactions[0].id)).toEqual([1]);
  });

  it('never uses expense evidence for transfers, unequal totals or grouped matches', async () => {
    jest.mocked(prisma.financialTransaction.findMany).mockResolvedValue([
      rows[0], { ...rows[1], type: 'TRANSFER', toAccountId: 15 },
      { ...tx(3, learned.description), amount: '18' }, { ...tx(4, learned.description), amount: '1' }
    ] as any);
    const { candidates } = await Service.candidates(context, month, [item.id]);
    expect(candidates.some(row => row.transactions.length === 2)).toBe(true);
    expect(candidates.every(row => !row.historyReason)).toBe(true);
  });

  it('does not expose shared evidence to AI or override its explicit choice on file imports', async () => {
    jest.mocked(prisma.bankStatementItem.findMany).mockResolvedValue([{ ...item, identityKey: 'FILE:example' }] as any);
    jest.mocked(suggestBankMatchByAi).mockImplementation(async ({ candidates }) => {
      const first = candidates.find(c => c.transactions[0].id === 1)!;
      return { candidates: [{ ...first, source: 'AI' }, ...candidates.filter(c => c !== first)] };
    });
    const { candidates } = await Service.candidates(context, month, [item.id], true);
    expect(suggestBankMatchByAi).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(jest.mocked(suggestBankMatchByAi).mock.calls)).not.toContain(learned.reason);
    expect(candidates[0].source).toBe('AI');
    expect(candidates[1].historyReason).toBe(learned.reason);
  });

  it('keeps the confirmed description and category together, including when the category is inconclusive', async () => {
    await expect(suggest()).resolves.toEqual({
      suggestedDescription: learned.description, suggestedCategoryId: 5, suggestionCount: 6, historyReason: learned.reason
    });
    shared.mockResolvedValueOnce(new Map([[item.description, { ...learned, categoryId: null, categoryCount: 0 }]]));
    await expect(suggest()).resolves.toMatchObject({ suggestedDescription: learned.description, suggestedCategoryId: null });
    expect(openFinanceSuggestion).not.toHaveBeenCalled();
  });

  it('preserves the local Open Finance fallback on failure and does not log financial data', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    try {
      shared.mockRejectedValueOnce(new Error(learned.description));
      const local = { suggestedDescription: 'Outra compra', suggestedCategoryId: 2, suggestionCount: 1 };
      jest.mocked(openFinanceSuggestion).mockResolvedValueOnce(local);
      await expect(suggest()).resolves.toEqual(local);
      expect(loadReconciliationDescriptionSuggestions).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain(learned.description);
    } finally {
      warn.mockRestore();
    }
  });
});
