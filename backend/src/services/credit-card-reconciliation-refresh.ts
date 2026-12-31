import type {
  CreditCardReconciliationSourceType,
  ReconciliationPreviewItem
} from './credit-card-statement-reconciliation.service';

type SavedItem = { sourceItemId: string; snapshot: unknown; resolution: string };
type Row = { id: string; item: ReconciliationPreviewItem; resolution?: string };
type ChangeKind = 'ADDED' | 'CHANGED' | 'REMOVED' | 'AMBIGUOUS';

function savedRow(saved: SavedItem): Row {
  return {
    id: saved.sourceItemId,
    item: saved.snapshot as ReconciliationPreviewItem,
    resolution: saved.resolution
  };
}

function describe({ id, item, resolution }: Row) {
  return {
    id,
    description: item.sourceDescription,
    amount: item.amount,
    date: item.purchaseDate,
    direction: item.direction,
    ...(item.cardSuffix && { cardSuffix: item.cardSuffix }),
    ...(item.installmentNumber && {
      installmentNumber: item.installmentNumber, totalInstallments: item.totalInstallments
    }),
    ...(resolution && { resolution })
  };
}

type Change = {
  kind: ChangeKind;
  reason?: 'LINK_CHANGED';
  before?: ReturnType<typeof describe>;
  after?: ReturnType<typeof describe>;
};

// The bank's data identifies a purchase. Match candidates, suggestions and the
// Cash description can all change independently of that purchase.
function identity({ item }: Row, omit?: 'amount' | 'date') {
  return JSON.stringify([
    item.kind, item.direction, item.sourceDescription, item.cardSuffix,
    item.installmentNumber, item.totalInstallments,
    item.canImport, item.canImportAsCredit ?? false,
    ...(omit === 'date' ? [] : [item.purchaseDate, item.datePrecision]),
    ...(omit === 'amount' ? [] : [item.amount, item.signedAmount])
  ]);
}

export function movementIdentity(item: ReconciliationPreviewItem, omit?: 'amount' | 'date') {
  return identity({ item, id: item.id }, omit);
}

function index(rows: Set<Row>, key: (row: Row) => string) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const value = key(row);
    const group = groups.get(value);
    if (group) group.push(row);
    else groups.set(value, [row]);
  }
  return groups;
}

export function planCardRefresh(
  sourceType: CreditCardReconciliationSourceType,
  previous: SavedItem[],
  incoming: ReconciliationPreviewItem[]
) {
  const oldRows = new Set(previous.map(savedRow));
  const newRows = new Set<Row>(incoming.map(item => ({ id: item.id, item })));
  const preserved = new Map<string, string>();
  const changes: Change[] = [];
  let preservedCount = 0;

  // Consume a group once. Pairing ambiguous rows is for display only, never
  // evidence that a saved decision belongs to any one of those rows.
  function compare(
    key: (row: Row) => string,
    classify: (before: Row, after: Row) => 'UNCHANGED' | 'CHANGED' | 'AMBIGUOUS'
  ) {
    const oldGroups = index(oldRows, key);
    for (const [value, next] of index(newRows, key)) {
      const prior = oldGroups.get(value);
      if (!prior) continue;
      const unique = prior.length === 1 && next.length === 1;
      next.forEach((after, i) => {
        const before = prior[i];
        const kind = unique ? classify(before, after) : 'AMBIGUOUS';
        if (kind === 'UNCHANGED') {
          preserved.set(after.id, before.id);
          if (before.resolution !== 'PENDING') preservedCount++;
        } else {
          changes.push({ kind, ...(before && { before: describe(before) }), after: describe(after) });
        }
        newRows.delete(after);
      });
      prior.forEach((before, i) => {
        if (i >= next.length) changes.push({ kind: 'REMOVED', before: describe(before) });
        oldRows.delete(before);
      });
    }
  }

  if (sourceType === 'OPEN_FINANCE' || sourceType === 'NUBANK_OFX') {
    compare(row => row.id, (before, after) =>
      identity(before) === identity(after) ? 'UNCHANGED' : 'CHANGED'
    );
    // A replacement provider ID or a reused OFX FITID requires review.
    compare(identity, () => 'AMBIGUOUS');
  } else {
    // CSV and PDF IDs are line numbers. Only a unique full match can carry a
    // decision. The two looser comparisons only label differences for review.
    compare(identity, () => 'UNCHANGED');
    compare(row => identity(row, 'amount'), () => 'CHANGED');
    compare(row => identity(row, 'date'), () => 'CHANGED');
  }

  for (const after of newRows) changes.push({ kind: 'ADDED', after: describe(after) });
  for (const before of oldRows) changes.push({ kind: 'REMOVED', before: describe(before) });
  const count = (kind: ChangeKind) => changes.filter(change => change.kind === kind).length;
  return {
    preserved,
    changes,
    summary: {
      preservedCount,
      unchangedCount: preserved.size,
      addedCount: count('ADDED'),
      changedCount: count('CHANGED'),
      removedCount: count('REMOVED'),
      ambiguousCount: count('AMBIGUOUS')
    }
  };
}

// A bank row may be identical even though the previously linked Cash entry
// has been deleted, edited or moved to a different invoice.
export function markRefreshChanged(
  plan: ReturnType<typeof planCardRefresh>,
  previous: SavedItem,
  incoming: ReconciliationPreviewItem
) {
  if (plan.preserved.get(incoming.id) !== previous.sourceItemId) return;
  plan.preserved.delete(incoming.id);
  plan.summary.unchangedCount--;
  if (previous.resolution !== 'PENDING') plan.summary.preservedCount--;
  plan.summary.changedCount++;
  plan.changes.push({
    kind: 'CHANGED',
    reason: 'LINK_CHANGED',
    before: describe(savedRow(previous)),
    after: describe({ id: incoming.id, item: incoming })
  });
}
