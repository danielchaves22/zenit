import { markRefreshChanged, planCardRefresh } from '../../src/services/credit-card-reconciliation-refresh';
import type { ReconciliationPreviewItem } from '../../src/services/credit-card-statement-reconciliation.service';

function row(id: string, fields: Partial<ReconciliationPreviewItem> = {}): ReconciliationPreviewItem {
  return {
    id, sequence: 1, status: 'SIMILAR', reason: 'AMOUNT_DIVERGENCE',
    kind: 'PURCHASE', direction: 'DEBIT', amount: '68.76', signedAmount: '68.76',
    purchaseDate: '2026-12-05T12:00:00.000Z', datePrecision: 'PURCHASE_DATE',
    sourceDescription: 'Assinatura', sourceSection: 'PURCHASES', cardSuffix: null,
    installmentNumber: null, totalInstallments: null, canImport: true, canImportAsCredit: false,
    nonImportableReason: null, matchedTransactions: [],
    categorySuggestion: {
      categoryId: null, categoryName: null, categoryColor: null, categoryIcon: null,
      source: null, reason: null
    },
    ...fields
  };
}

function saved(snapshot: ReconciliationPreviewItem, resolution = 'LINKED_FIXED') {
  return { sourceItemId: snapshot.id, snapshot, resolution };
}

const increased = { amount: '68.77', signedAmount: '68.77' };
const rescheduled = { purchaseDate: '2026-12-08T12:00:00.000Z' };

describe.each(['OPEN_FINANCE', 'NUBANK_OFX'] as const)('%s', source => {
  it('keeps decisions by stable ID even for identical purchases and ignores recalculated suggestions', () => {
    const plan = planCardRefresh(source, [saved(row('a')), saved(row('b'), 'IGNORED')], [
      row('b', { status: 'PENDING', reason: 'NO_MATCH' }),
      row('a', { sequence: 2, suggestedDescription: 'Nome editado' }),
      row('c', { sequence: 3 })
    ]);
    expect(plan.preserved).toEqual(new Map([['a', 'a'], ['b', 'b']]));
    expect(plan.summary).toEqual({
      preservedCount: 2, unchangedCount: 2, addedCount: 1, changedCount: 0,
      ambiguousCount: 0, removedCount: 0
    });
    expect(plan.changes).toEqual([{ kind: 'ADDED', after: {
      id: 'c', description: 'Assinatura', date: row('c').purchaseDate, direction: 'DEBIT', amount: '68.76'
    } }]);
  });

  it('does not carry a link across a new provider ID or a regenerated FITID', () => {
    const plan = planCardRefresh(source, [saved(row('a'))], [row('b')]);
    expect(plan.preserved.size).toBe(0);
    expect(plan.changes).toMatchObject([{ kind: 'AMBIGUOUS', before: { id: 'a' }, after: { id: 'b' } }]);
  });

  it('requires review when financial attributes change despite a stable ID', () => {
    const updates: Partial<ReconciliationPreviewItem>[] = [
      increased, rescheduled, { sourceDescription: 'Outra compra' },
      { kind: 'INSTALLMENT', installmentNumber: 2, totalInstallments: 4 },
      { direction: 'CREDIT', kind: 'CREDIT', signedAmount: '-68.76', canImport: false, canImportAsCredit: true }
    ];
    const plan = planCardRefresh(source, updates.map((_, i) => saved(row(String(i)))),
      updates.map((fields, i) => row(String(i), fields)));
    expect(plan.preserved.size).toBe(0);
    expect(plan.summary.changedCount).toBe(updates.length);
    expect(plan.changes[0]).toMatchObject({
      kind: 'CHANGED', before: { resolution: 'LINKED_FIXED', amount: '68.76' }, after: { amount: '68.77' }
    });
  });
});

describe.each(['NUBANK_CSV', 'BRADESCO_CSV', 'CAIXA_PDF'] as const)('%s', source => {
  it('maps old IDs to the right rows after a new purchase, removal and reorder', () => {
    const items = [
      row('1'),
      row('2', { sourceDescription: 'Restaurante' }),
      row('3', { sourceDescription: 'Mercado' }),
      row('4', { sourceDescription: 'Tarifa', purchaseDate: null, datePrecision: 'STATEMENT_REFERENCE' }),
      row('5', { sourceDescription: 'Ônibus' })
    ];
    const decisions = ['LINKED_FIXED', 'IGNORED', 'PENDING', 'IMPORTED', 'CONFIRMED_EXISTING'];
    const incoming = [items[3], row('x', { sourceDescription: 'Livraria' }), items[0], items[2], items[1]]
      .map((item, index) => ({ ...item, id: String(index + 1), sequence: index + 1 }));
    const plan = planCardRefresh(source, items.map((item, i) => saved(item, decisions[i])), incoming);
    expect(plan.preserved).toEqual(new Map([['1', '4'], ['3', '1'], ['4', '3'], ['5', '2']]));
    expect(plan.summary).toEqual({
      preservedCount: 3, unchangedCount: 4, addedCount: 1, changedCount: 0,
      ambiguousCount: 0, removedCount: 1
    });
    expect(plan.changes).toMatchObject([
      { kind: 'ADDED', after: { description: 'Livraria' } },
      { kind: 'REMOVED', before: { description: 'Ônibus', resolution: 'CONFIRMED_EXISTING' } }
    ]);
  });

  it('flags amount or date changes without preserving the old decision', () => {
    const before = [saved(row('1')), saved(row('2', { sourceDescription: 'Mercado' }), 'IMPORTED')];
    const plan = planCardRefresh(source, before, [
      row('1', { sourceDescription: 'Mercado', ...rescheduled }), row('2', increased)
    ]);
    expect(plan.preserved.size).toBe(0);
    expect(plan.summary.changedCount).toBe(2);
    expect(plan.changes).toHaveLength(2);
  });

  it('distinguishes refunds, card suffixes and installment numbers', () => {
    const items = [
      row('1', { cardSuffix: '1111' }),
      row('2', { cardSuffix: '2222' }),
      row('3', { kind: 'CREDIT', direction: 'CREDIT', signedAmount: '-68.76',
        canImport: false, canImportAsCredit: true }),
      row('4', { kind: 'INSTALLMENT', installmentNumber: 2, totalInstallments: 3 }),
      row('5', { kind: 'INSTALLMENT', installmentNumber: 3, totalInstallments: 3 })
    ];
    const incoming = [...items].reverse().map((item, i) => ({ ...item, id: String(i + 1) }));
    const plan = planCardRefresh(source, items.map(item => saved(item)), incoming);
    expect(plan.preserved).toEqual(new Map([['1', '5'], ['2', '4'], ['3', '3'], ['4', '2'], ['5', '1']]));
    expect(plan.changes).toHaveLength(0);
  });

  it.each([[1, 2], [2, 2], [3, 1]])('reviews every duplicate once (%i old and %i incoming)', (old, next) => {
    const rows = Array.from({ length: Math.max(old, next) }, (_, i) => row(String(i)));
    const plan = planCardRefresh(source, rows.slice(0, old).map(item => saved(item)), rows.slice(0, next));
    expect(plan.preserved.size).toBe(0);
    expect(plan.summary.ambiguousCount).toBe(next);
    expect(plan.summary.removedCount).toBe(Math.max(0, old - next));
    expect(plan.changes.flatMap(c => c.before?.id ?? [])).toEqual(rows.slice(0, old).map(r => r.id));
    expect(plan.changes.flatMap(c => c.after?.id ?? [])).toEqual(rows.slice(0, next).map(r => r.id));
  });
});

it('marks a stale Cash link once, preserving the other row after renumbering', () => {
  const prior = [saved(row('1')), saved(row('2', increased), 'IMPORTED')];
  const incoming = [row('1', increased), row('2')];
  const plan = planCardRefresh('NUBANK_CSV', prior, incoming);
  markRefreshChanged(plan, prior[0], incoming[0]);
  markRefreshChanged(plan, prior[0], incoming[1]);
  markRefreshChanged(plan, prior[0], incoming[1]);
  expect(plan.preserved).toEqual(new Map([['1', '2']]));
  expect(plan.summary).toMatchObject({ preservedCount: 1, unchangedCount: 1, changedCount: 1 });
  expect(plan.changes).toMatchObject([{ kind: 'CHANGED', before: { id: '1' }, after: { id: '2' } }]);
});
