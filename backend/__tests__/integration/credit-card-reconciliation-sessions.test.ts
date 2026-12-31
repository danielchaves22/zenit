import { createHash } from 'crypto';
import {
  CreditCardInvoiceStatus,
  PrismaClient,
  TransactionStatus,
  TransactionType
} from '@prisma/client';
import CreditCardReconciliationCategorySuggestionService from '../../src/services/credit-card-reconciliation-category-suggestion.service';
import CreditCardInvoiceService from '../../src/services/credit-card-invoice.service';
import FinancialTransactionService from '../../src/services/financial-transaction.service';
import FixedTransactionService from '../../src/services/fixed-transaction.service';
import CreditCardReconciliationSessionService, {
  CreditCardReconciliationSessionError,
  type CreditCardReconciliationSessionContext
} from '../../src/services/credit-card-reconciliation-session.service';
import CreditCardStatementReconciliationService from '../../src/services/credit-card-statement-reconciliation.service';
import BankReconciliationService from '../../src/services/bank-reconciliation.service';
import { normalizeDescription } from '../../src/services/bank-statement-parser';
import { creditCardOfx } from '../fixtures/credit-card-ofx';
import * as cardApi from '../../src/services/open-finance-card';
import { PluggyClient, type PluggyBill, type PluggyCardMovement } from '../../src/services/pluggy-client';
import { hash } from '../../src/services/bank-statement-parser';

jest.mock('../../src/services/cache.service', () => ({
  __esModule: true,
  default: {
    invalidatePattern: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    getAccountBalanceKey: (id: number) => String(id)
  }
}));

jest.mock('../../src/services/credit-card-reconciliation-category-suggestion.service', () => ({
  __esModule: true,
  default: {
    suggestForItems: jest.fn(async ({ items }: { items: Array<{ id: string }> }) =>
      new Map(items.map((item) => [item.id, {
        categoryId: null,
        categoryName: null,
        categoryColor: null,
        categoryIcon: null,
        source: null,
        reason: null
      }]))
    )
  }
}));

const prisma = new PrismaClient();

function nubankFile(rows: Array<[string, string, string]>) {
  return Buffer.from([
    'date,title,amount',
    ...rows.map(([date, title, amount]) => `${date},${title},"${amount}"`)
  ].join('\n')).toString('base64');
}

function buildV1IdentityKeys(
  snapshots: any[],
  options: { includeCanImportAsCredit: boolean }
) {
  const occurrences = new Map<string, number>();

  return snapshots.map((snapshot, index) => {
    const identity = {
      kind: snapshot.kind,
      direction: snapshot.direction,
      amount: snapshot.amount,
      signedAmount: snapshot.signedAmount,
      purchaseDate: snapshot.purchaseDate,
      datePrecision: snapshot.datePrecision,
      installmentNumber: snapshot.installmentNumber,
      totalInstallments: snapshot.totalInstallments,
      sourceDescription: snapshot.sourceDescription,
      sourceSection: snapshot.sourceSection,
      cardSuffix: snapshot.cardSuffix,
      canImport: snapshot.canImport,
      ...(options.includeCanImportAsCredit
        ? { canImportAsCredit: snapshot.canImportAsCredit }
        : {}),
      nonImportableReason: snapshot.nonImportableReason
    };
    const seed = JSON.stringify(identity);
    const occurrence = (occurrences.get(seed) || 0) + 1;
    occurrences.set(seed, occurrence);

    return createHash('sha256')
      .update(`${seed}|occurrence:${occurrence}|position:${index + 1}`)
      .digest('hex');
  });
}

function isPostgresNowaitLockError(error: unknown) {
  const candidate = error as { code?: string; meta?: unknown; message?: string };
  const details = `${JSON.stringify(candidate.meta || {})} ${candidate.message || ''}`;
  return candidate.code === 'P2010' && (
    details.includes('55P03') || details.includes('could not obtain lock')
  );
}

describe('Credit-card reconciliation persisted sessions', () => {
  let companyId: number;
  let userId: number;
  let accountId: number;
  let categoryId: number;
  let context: CreditCardReconciliationSessionContext;

  beforeAll(async () => {
    const company = await prisma.company.create({
      data: {
        name: 'Credit-card reconciliation session test',
        code: Number(`6${String(Date.now()).slice(-7)}`)
      }
    });
    companyId = company.id;
    const user = await prisma.user.create({
      data: {
        name: 'Card reconciler',
        email: `card-reconciliation-${Date.now()}@test.invalid`,
        password: 'not-a-real-password',
        role: 'ADMIN'
      }
    });
    userId = user.id;
    const cashApp = await prisma.ecosystemApp.upsert({
      where: { appKey: 'ZENIT_CASH' }, create: { appKey: 'ZENIT_CASH', name: 'Zenit Cash' }, update: { isActive: true }
    });
    await prisma.userCompany.create({ data: { companyId, userId, role: 'ADMIN' } });
    await prisma.companyAppEntitlement.create({ data: { companyId, appId: cashApp.id } });
    await prisma.userAppGrant.create({ data: { companyId, userId, appId: cashApp.id } });
  });

  beforeEach(async () => {
    jest.mocked(CreditCardReconciliationCategorySuggestionService.suggestForItems).mockClear();
    await prisma.creditCardReconciliationSession.deleteMany({
      where: { account: { companyId } }
    });
    await prisma.financialTransaction.deleteMany({ where: { companyId } });
    await prisma.creditCardInvoice.deleteMany({ where: { account: { companyId } } });
    await prisma.financialCategory.deleteMany({ where: { companyId } });
    await prisma.financialAccount.deleteMany({ where: { companyId } });

    const account = await prisma.financialAccount.create({
      data: {
        name: `Nubank card ${Date.now()}`,
        type: 'CREDIT_CARD',
        balance: 0,
        allowNegativeBalance: true,
        creditLimit: 5000,
        statementClosingDay: 10,
        statementDueDay: 15,
        bankName: 'Nubank',
        bankCode: 'NUBANK',
        companyId
      }
    });
    accountId = account.id;
    categoryId = (await prisma.financialCategory.create({
      data: { name: 'Compras', type: 'EXPENSE', companyId }
    })).id;
    context = { accountId, companyId, userId };
  });

  afterAll(async () => {
    await prisma.creditCardReconciliationSession.deleteMany({
      where: { account: { companyId } }
    });
    await prisma.financialTransaction.deleteMany({ where: { companyId } });
    await prisma.creditCardInvoice.deleteMany({ where: { account: { companyId } } });
    await prisma.financialCategory.deleteMany({ where: { companyId } });
    await prisma.financialAccount.deleteMany({ where: { companyId } });
    await prisma.userCompany.deleteMany({ where: { companyId } });
    await prisma.company.delete({ where: { id: companyId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  describe('Open Finance', () => {
    const input = { sourceType: 'OPEN_FINANCE' as const, billKey: hash('bill'),
      targetReferenceYear: 2026, targetReferenceMonth: 8 };
    const purchase = {
      id: 'purchase', providerId: null, type: 'DEBIT' as const, billId: 'bill', status: 'POSTED' as const,
      date: '2026-08-02', purchaseDate: '2026-06-02', description: 'Loja', descriptionRaw: 'Loja * Cartao',
      amount: '47.00', installmentNumber: 3, totalInstallments: 6, operationType: 'COMPRA',
      merchant: null, balance: null, category: 'Shopping', categoryId: '123'
    };
    const bill = {
      accountKey: hash('card'), linkId: 1, bill: { key: input.billKey, totalAmount: '47.00', dueDate: '2026-08-15' },
      movements: [purchase, {
        ...purchase, id: 'payment', type: 'CREDIT' as const, amount: '-30.00', description: 'Débito em conta',
        operationType: 'PAGAMENTO', installmentNumber: null, totalInstallments: null
      }]
    };
    const previous = { ...process.env };
    beforeEach(async () => {
      Object.assign(process.env, { PLUGGY_CLIENT_ID: 'test', PLUGGY_CLIENT_SECRET: 'test',
        PLUGGY_USER_ID: String(userId), PLUGGY_COMPANY_ID: String(companyId) });
      Object.assign(context, { role: 'ADMIN', appKey: 'ZENIT_CASH' });
      await prisma.cashOpenFinanceConnection.create({ data: {
        userId, companyId, itemId: 'test-item', bankName: 'Nubank'
      } });
      await prisma.cashOpenFinanceLink.create({ data: {
        userId, companyId, itemId: 'test-item', accountId, bankName: 'Nubank', remoteAccountId: 'card',
        accountSignature: hash(JSON.stringify(['CREDIT_CARD', 'GENERAL', null, 'NUBANK', null, null]))
      } });
      jest.spyOn(cardApi, 'readCardBill').mockResolvedValue(bill);
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      for (const name of ['PLUGGY_CLIENT_ID', 'PLUGGY_CLIENT_SECRET', 'PLUGGY_USER_ID', 'PLUGGY_COMPANY_ID']) {
        if (previous[name] === undefined) delete process.env[name];
        else process.env[name] = previous[name];
      }
      await prisma.cashOpenFinanceLink.deleteMany({ where: { companyId } });
      await prisma.cashOpenFinanceConnection.deleteMany({ where: { companyId } });
    });

    describe('provisional statements', () => {
      const service = CreditCardReconciliationSessionService;
      const target = { sourceType: input.sourceType, targetReferenceYear: 2026, targetReferenceMonth: 8 };
      const shop: PluggyCardMovement = { ...purchase, status: 'PENDING', billId: null };
      const cafe: PluggyCardMovement = {
        ...shop, id: 'cafe', date: '2026-08-04', description: 'Café', amount: '9.00',
        installmentNumber: null, totalInstallments: null, purchaseDate: null
      };
      const taxi: PluggyCardMovement = {
        ...cafe, id: 'taxi', date: '2026-08-05', description: 'Táxi', amount: '23.00'
      };
      let unassigned: PluggyCardMovement[];
      let bills: PluggyBill[];
      let posted: PluggyCardMovement[];

      // Keep the real list, selection, linkage and snapshot checks. Only the bank is simulated.
      beforeEach(() => {
        jest.mocked(cardApi.readCardBill).mockRestore();
        unassigned = [shop, cafe, taxi];
        bills = [];
        posted = [];
        jest.spyOn(PluggyClient.prototype, 'getCardStatement').mockImplementation(async (_card, _item, select) => {
          const selected = select && bills.find(select);
          const movements = select ? posted.filter(row => row.billId === selected?.id) : unassigned;
          return { bills, selected, movements };
        });
      });

      const list = () => cardApi.listCardBills({ ...context, role: 'ADMIN' });
      const start = (...provisionalItemKeys: string[]) => service.start(context, { ...target, provisionalItemKeys });
      const persisted = (id: number) => prisma.creditCardReconciliationSession.findUniqueOrThrow({ where: { id } });
      const importItem = (itemId: string) => ({ itemId, description: 'Material de escritório', categoryId });

      async function closeBill(month: number, rows: PluggyCardMovement[], totalAmount: string) {
        const id = 'bill-' + month;
        const dueDate = '2026-' + String(month).padStart(2, '0') + '-15';
        bills.push({ id, dueDate, totalAmount });
        posted.push(...rows.map(row => ({ ...row, status: 'POSTED' as const, billId: id })));
        unassigned = unassigned.filter(row => !rows.some(other => row.id === other.id));
        const { key: billKey } = (await list()).bills.find(b => b.dueDate === dueDate)!;
        return { sourceType: target.sourceType, billKey };
      }

      it('starts with selected movements only and preserves the imported installment through both updates', async () => {
        const [first, second, third] = (await list()).unassigned;
        expect(first.key).toBe(hash(hash('card') + ':' + shop.id));
        const { session, preview } = await start(first.key);
        expect(preview.statement).toMatchObject({ openFinance: { provisional: true }, totalAmount: '47.00' });
        expect(preview.items.map(row => row.id)).toEqual([first.key]);
        expect(await persisted(session.id)).toMatchObject({ openFinanceBillKey: null, status: 'OPEN' });
        expect((await list()).unassigned.map(row => row.assignedReference)).toEqual(['08/2026', undefined, undefined]);
        expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);

        const imported = await service.commit(context, session.id, session.revision, [importItem(first.key)]);
        const saved = await prisma.creditCardReconciliationItem.findFirstOrThrow({
          where: { sessionId: session.id, sourceItemId: first.key }, include: { transactions: true, descriptionHistory: true }
        });
        expect(saved.resolution).toBe('IMPORTED');
        expect(saved.descriptionHistory?.sourceDescription).toBe(shop.description);
        expect(imported.progress.pendingCount).toBe(0);
        await expect(service.updateStatus(context, session.id, imported.session.revision, 'COMPLETED'))
          .rejects.toThrow(/provisória|definitiva|oficial/i);

        const add = {
          sourceType: target.sourceType, expectedRevision: imported.session.revision, provisionalItemKeys: [second.key]
        };
        const draft = await service.refresh(context, session.id, add);
        expect(draft.summary).toMatchObject({ preservedCount: 1, addedCount: 1, removedCount: 0 });
        expect((await service.get(context, 2026, 8)).progress?.totalCount).toBe(1);
        const updated = await service.refresh(context, session.id, { ...add, previewToken: draft.previewToken });
        expect(updated.preview.items.map(row => row.id)).toEqual([first.key, second.key]);
        expect(updated.progress).toMatchObject({ importedCount: 1, pendingCount: 1 });
        const ignored = await service.decide(context, session.id, second.key, {
          decision: 'IGNORE', expectedRevision: updated.session.revision
        });

        const official = await closeBill(8, [taxi, cafe, shop], '79.00');
        const promote = { ...official, expectedRevision: ignored.session.revision };
        const plan = await service.refresh(context, session.id, promote);
        expect(plan.summary).toMatchObject({ preservedCount: 2, addedCount: 1, removedCount: 0 });
        expect((await persisted(session.id)).openFinanceBillKey).toBeNull();
        const confirm = { ...promote, previewToken: plan.previewToken };
        posted[0] = { ...posted[0], amount: '23.01' };
        await expect(service.refresh(context, session.id, confirm)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        posted[0] = { ...posted[0], amount: taxi.amount };
        const result = await service.refresh(context, session.id, confirm);
        expect(result.session.id).toBe(session.id);
        expect(result.preview.statement.openFinance).toMatchObject({ billKey: official.billKey });
        expect((await persisted(session.id)).openFinanceBillKey).toBe(official.billKey);
        expect(result.preview.items.map(row => row.progress.resolution)).toEqual(['IMPORTED', 'IGNORED', 'PENDING']);
        expect(await prisma.creditCardReconciliationItem.findUniqueOrThrow({
          where: { id: saved.id }, include: { transactions: true, descriptionHistory: true }
        })).toMatchObject({ sourceItemId: first.key, transactions: saved.transactions, descriptionHistory: saved.descriptionHistory });
        await expect(service.refresh(context, session.id, confirm)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        const last = await service.decide(context, session.id, third.key, {
          decision: 'IGNORE', expectedRevision: result.session.revision
        });
        const completed = await service.updateStatus(context, session.id, last.session.revision, 'COMPLETED');
        expect(completed.session.status).toBe('COMPLETED');
        expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);
      }, 30000);

      it('requires fresh selections from this owner and card, without reusing a purchase in a second month', async () => {
        const [first, second] = (await list()).unassigned;
        await expect(start()).rejects.toMatchObject({ status: 400 });
        await expect(start(first.key, first.key)).rejects.toMatchObject({ status: 409 });
        await expect(start(hash('other-card'))).rejects.toMatchObject({ status: 409 });
        await expect(service.start({ ...context, userId: userId + 1 }, { ...target, provisionalItemKeys: [first.key] }))
          .rejects.toMatchObject({ status: 403 });
        expect(await prisma.creditCardReconciliationSession.count({ where: { accountId } })).toBe(0);
        const { session } = await start(first.key);
        const september = { ...target, targetReferenceMonth: 9 };
        await expect(service.start(context, { ...september, provisionalItemKeys: [first.key] }))
          .rejects.toMatchObject({ status: 409 });
        const other = await service.start(context, { ...september, provisionalItemKeys: [second.key] });
        await expect(service.refresh(context, other.session.id, {
          sourceType: target.sourceType, expectedRevision: other.session.revision, provisionalItemKeys: [first.key]
        })).rejects.toMatchObject({ status: 409 });
        const wrongMonth = await closeBill(9, [cafe], '9.00');
        await expect(service.refresh(context, session.id, { ...wrongMonth, expectedRevision: session.revision }))
          .rejects.toThrow(/vencimento|referência/i);
        await prisma.cashOpenFinanceLink.updateMany({ where: { accountId }, data: { remoteAccountId: 'other-card' } });
        await expect(service.refresh(context, session.id, {
          sourceType: target.sourceType, expectedRevision: session.revision, provisionalItemKeys: []
        })).rejects.toMatchObject({ status: 409 });
        expect(await persisted(session.id)).toMatchObject({ revision: session.revision, openFinanceBillKey: null });
      });

      it('reserves a movement only once when two provisional reviews start concurrently', async () => {
        const [first] = (await list()).unassigned;
        const results = await Promise.allSettled([8, 9].map(targetReferenceMonth =>
          service.start(context, { ...target, targetReferenceMonth, provisionalItemKeys: [first.key] })
        ));
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        expect(await prisma.creditCardReconciliationItem.count({
          where: { session: { accountId }, sourceItemId: first.key }
        })).toBe(1);
      });

      it('keeps missing provisional evidence, disallows its import and reopens a changed amount for review', async () => {
        const [first, second] = (await list()).unassigned;
        const { session } = await start(first.key, second.key);
        const ignored = await service.decide(context, session.id, first.key, {
          decision: 'IGNORE', expectedRevision: session.revision
        });
        const changed = { ...shop, amount: '49.00' };
        unassigned = [changed];
        const request = { sourceType: target.sourceType, expectedRevision: ignored.session.revision, provisionalItemKeys: [] };
        const plan = await service.refresh(context, session.id, request);
        expect(plan.changes).toContainEqual(expect.objectContaining({
          kind: 'CHANGED', before: expect.objectContaining({ id: first.key, resolution: 'IGNORED' })
        }));
        const applied = await service.refresh(context, session.id, { ...request, previewToken: plan.previewToken });
        expect(applied.preview.items).toHaveLength(2);
        expect(applied.preview.items[0]).toMatchObject({ id: first.key, amount: '49', progress: { resolution: 'PENDING' } });
        expect(applied.preview.items[1]).toMatchObject({ id: second.key, openFinance: { unavailable: true } });
        await expect(service.commit(context, session.id, applied.session.revision, [importItem(second.key)]))
          .rejects.toMatchObject({ status: 409 });
        expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
      });

      it('prevents confirmation in the official bill while the purchase is reserved in another provisional month', async () => {
        const [, second] = (await list()).unassigned;
        const august = await start(second.key);
        const invoice = await prisma.creditCardInvoice.create({ data: {
          accountId, referenceYear: 2026, referenceMonth: 9, status: 'OPEN', totalAmount: 9,
          closingDate: new Date('2026-09-10T12:00:00Z'), dueDate: new Date('2026-09-15T12:00:00Z')
        } });
        const local = await prisma.financialTransaction.create({ data: {
          companyId, categoryId, createdBy: userId, creditCardInvoiceId: invoice.id, fromAccountId: accountId,
          description: cafe.description, amount: cafe.amount, date: new Date(cafe.date + 'T12:00:00Z'),
          type: 'EXPENSE', status: 'COMPLETED'
        } });
        const september = await service.start(context, {
          ...target, targetReferenceMonth: 9, ...await closeBill(9, [cafe], '9.00')
        });
        expect(september.preview.items[0]).toMatchObject({
          id: second.key, progress: { resolution: 'PENDING' },
          previousDecision: { reference: '08/2026', blockConfirmation: true, blockImport: true, canTransfer: false }
        });
        await expect(service.decide(context, september.session.id, second.key, {
          decision: 'CONFIRM_EXISTING', expectedRevision: september.session.revision, transactionIds: [local.id]
        })).rejects.toMatchObject({ status: 409 });
        expect((await persisted(august.session.id)).revision).toBe(august.session.revision);
        expect((await persisted(september.session.id)).revision).toBe(september.session.revision);
        expect(await prisma.creditCardReconciliationItemTransaction.count({ where: { transactionId: local.id } })).toBe(0);
      });

      it('allows an explicit transfer of an ignored purchase that the bank posts to a different month', async () => {
        const [first, second] = (await list()).unassigned;
        const { session } = await start(first.key, second.key);
        const ignored = await service.decide(context, session.id, second.key, {
          decision: 'IGNORE', expectedRevision: session.revision
        });
        const request = { ...await closeBill(8, [shop], '47.00'), expectedRevision: ignored.session.revision };
        const plan = await service.refresh(context, session.id, request);
        expect(plan.summary.removedCount).toBe(1);
        await service.refresh(context, session.id, { ...request, previewToken: plan.previewToken });
        const september = await service.start(context, {
          ...target, targetReferenceMonth: 9, ...await closeBill(9, [cafe], '9.00')
        });
        const row = september.preview.items[0];
        expect(row).toMatchObject({
          id: second.key, progress: { resolution: 'PENDING' },
          previousDecision: { reference: '08/2026', canTransfer: true, token: expect.any(String) }
        });
        const decision = { decision: 'TRANSFER_PREVIOUS' as const, expectedRevision: september.session.revision };
        await expect(service.decide(context, september.session.id, row.id, {
          ...decision, previousDecisionToken: hash('invalid')
        })).rejects.toMatchObject({ status: 409 });
        const transferred = await service.decide(context, september.session.id, row.id, {
          ...decision, previousDecisionToken: row.previousDecision!.token
        });
        expect(transferred.preview.items[0].progress.resolution).toBe('IGNORED');
        expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
      });

      it('blocks a duplicate when an imported purchase disappears and returns under a new provisional ID', async () => {
        const [first] = (await list()).unassigned;
        const { session } = await start(first.key);
        const imported = await service.commit(context, session.id, session.revision, [importItem(first.key)]);
        unassigned = [{ ...shop, id: 'new-id' }];
        const [replacement] = (await list()).unassigned;
        const request = {
          sourceType: target.sourceType, expectedRevision: imported.session.revision, provisionalItemKeys: [replacement.key]
        };
        const { previewToken } = await service.refresh(context, session.id, request);
        const updated = await service.refresh(context, session.id, { ...request, previewToken });
        expect(updated.preview.items.find(row => row.id === first.key)).toMatchObject({
          openFinance: { unavailable: true }, progress: { resolution: 'IMPORTED' }
        });
        expect(updated.preview.items.find(row => row.id === replacement.key)).toMatchObject({
          progress: { resolution: 'PENDING' },
          previousDecision: { blockImport: true, blockConfirmation: true, canTransfer: false }
        });
        const original = await prisma.financialTransaction.findFirstOrThrow({ where: { companyId } });
        await expect(service.decide(context, session.id, replacement.key, {
          decision: 'CONFIRM_EXISTING', expectedRevision: updated.session.revision, transactionIds: [original.id]
        })).rejects.toThrow(/fatura definitiva/);
        await expect(service.commit(context, session.id, updated.session.revision, [importItem(replacement.key)]))
          .rejects.toMatchObject({ status: 409 });
        expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);
      });

      it('requires manual one-to-one transfers for two identical purchases with new bank IDs', async () => {
        unassigned = [cafe, { ...cafe, id: 'another-cafe' }];
        const [first, second] = (await list()).unassigned;
        const { session } = await start(first.key, second.key);
        const imported = await service.commit(context, session.id, session.revision, [
          { itemId: first.key, description: 'Café da manhã', categoryId },
          { itemId: second.key, description: 'Café da tarde', categoryId }
        ]);
        expect(imported.progress.importedCount).toBe(2);
        const originals = await prisma.financialTransaction.findMany({ where: { companyId } });
        const official = await closeBill(8, [
          { ...cafe, id: 'new-cafe-1' }, { ...cafe, id: 'new-cafe-2' }
        ], '18.00');
        const request = { ...official, expectedRevision: imported.session.revision };
        const plan = await service.refresh(context, session.id, request);
        expect(plan.summary).toMatchObject({ preservedCount: 0, ambiguousCount: 2 });
        const promoted = await service.refresh(context, session.id, { ...request, previewToken: plan.previewToken });
        const [left, right] = promoted.preview.items;
        for (const item of [left, right]) {
          expect(item.progress.resolution).toBe('PENDING');
          expect(item.previousDecision).toMatchObject({
            canTransfer: true, blockImport: true,
            choices: [
              { token: expect.any(String), label: expect.any(String) },
              { token: expect.any(String), label: expect.any(String) }
            ]
          });
          const choices = item.previousDecision!.choices!;
          expect(choices[0].token).not.toBe(choices[1].token);
          expect(choices[0].label).not.toBe(choices[1].label);
        }
        const choice = left.previousDecision!.choices![1];
        const firstTransfer = await service.decide(context, session.id, left.id, {
          decision: 'TRANSFER_PREVIOUS', previousDecisionToken: choice.token,
          expectedRevision: promoted.session.revision
        });
        const remaining = firstTransfer.preview.items.find(row => row.id === right.id)!.previousDecision!;
        expect(remaining).toMatchObject({ blockImport: true, canTransfer: true });
        const remainingChoices = remaining.choices?.length ? remaining.choices : [{ token: remaining.token }];
        expect(remainingChoices).toHaveLength(1);
        const decision = { decision: 'TRANSFER_PREVIOUS' as const, expectedRevision: firstTransfer.session.revision };
        await expect(service.decide(context, session.id, right.id, {
          ...decision, previousDecisionToken: choice.token
        })).rejects.toMatchObject({ status: 409 });
        const secondTransfer = await service.decide(context, session.id, right.id, {
          ...decision, previousDecisionToken: remainingChoices[0].token
        });
        expect(secondTransfer.progress.confirmedExistingCount).toBe(2);
        const claims = secondTransfer.preview.items.flatMap(item => item.progress.transactionIds);
        expect(claims.sort()).toEqual(originals.map(transaction => transaction.id).sort());
        const after = await prisma.financialTransaction.findMany({ where: { companyId } });
        expect(after.map(row => row.openFinanceCardMovementKey).sort()).toEqual([left.id, right.id].sort());
      }, 30000);

      it('requires review to treat a different ID and amount as a distinct pending purchase', async () => {
        const [first] = (await list()).unassigned;
        const { session } = await start(first.key);
        const imported = await service.commit(context, session.id, session.revision, [importItem(first.key)]);
        const original = await prisma.financialTransaction.findFirstOrThrow({ where: { companyId } });
        const official = await closeBill(8, [{ ...shop, id: 'new-id', amount: '47.01' }], '47.01');
        const request = { ...official, expectedRevision: imported.session.revision };
        const plan = await service.refresh(context, session.id, request);
        const promoted = await service.refresh(context, session.id, { ...request, previewToken: plan.previewToken });
        const row = promoted.preview.items[0];
        expect(row.previousDecision).toMatchObject({
          blockImport: true, allowDistinct: true, token: expect.any(String),
          choices: [{ token: expect.any(String), label: expect.stringContaining(original.description) }]
        });
        const review = { decision: 'REVIEW_DISTINCT' as const, expectedRevision: promoted.session.revision };
        await expect(service.decide(context, session.id, row.id, {
          ...review, previousDecisionToken: row.previousDecision!.choices![0].token
        })).rejects.toMatchObject({ status: 409 });
        await service.decide(context, session.id, row.id, {
          ...review, previousDecisionToken: row.previousDecision!.token
        });
        const reopened = await service.get(context, 2026, 8);
        expect(reopened.preview!.items[0]).toMatchObject({
          amount: '47.01', progress: { resolution: 'PENDING', transactionIds: [] }
        });
        expect(reopened.preview!.items[0].previousDecision?.blockImport).not.toBe(true);
        expect(await prisma.financialTransaction.findMany({ where: { companyId } })).toEqual([original]);
      }, 30000);

      it('blocks duplicate import on bank ID replacement and reuses the original purchase only on confirmation', async () => {
        const [first] = (await list()).unassigned;
        const { session } = await start(first.key);
        const imported = await service.commit(context, session.id, session.revision, [importItem(first.key)]);
        const original = await prisma.financialTransaction.findFirstOrThrow({ where: { companyId } });
        const replacement = { ...shop, id: 'new-id' };
        const official = await closeBill(8, [replacement], '47.00');
        const request = { ...official, expectedRevision: imported.session.revision };
        const plan = await service.refresh(context, session.id, request);
        expect(plan.summary).toMatchObject({ preservedCount: 0, ambiguousCount: 1 });
        const promoted = await service.refresh(context, session.id, { ...request, previewToken: plan.previewToken });
        const row = promoted.preview.items[0];
        expect(row.id).not.toBe(first.key);
        expect(row).toMatchObject({
          progress: { resolution: 'PENDING' },
          previousDecision: { canTransfer: true, blockImport: true, token: expect.any(String) }
        });
        await expect(service.commit(context, session.id, promoted.session.revision, [importItem(row.id)]))
          .rejects.toMatchObject({ status: 409 });
        const result = await service.decide(context, session.id, row.id, {
          decision: 'TRANSFER_PREVIOUS', previousDecisionToken: row.previousDecision!.token,
          expectedRevision: promoted.session.revision
        });
        expect(result.preview.items[0].progress).toMatchObject({
          resolution: 'CONFIRMED_EXISTING', transactionIds: [original.id]
        });
        expect(await prisma.financialTransaction.findMany({ where: { companyId } })).toMatchObject([
          { id: original.id, description: original.description, amount: original.amount, categoryId,
            openFinanceCardMovementKey: row.id }
        ]);
        await service.reset(context, session.id, result.session.revision);
        const replay = await service.start(context, { ...target, ...official });
        expect(replay.preview.items[0]).toMatchObject({
          id: row.id, operationalMatchState: 'UNCONFIRMED', matchedTransactions: [expect.objectContaining({ id: original.id })]
        });
      }, 30000);
    });

    it('requires manual confirmation, preserves evidence and imports only the selected installment once', async () => {
      const service = CreditCardReconciliationSessionService;
      const started = await service.start(context, input);
      const { id, revision } = started.session;
      const item = started.preview.items.find(row => row.kind === 'INSTALLMENT')!;
      expect(item).toMatchObject({ amount: '47', installmentNumber: 3, totalInstallments: 6,
        progress: { resolution: 'PENDING' }, openFinance: { category: 'Shopping' } });
      expect(started.preview.items.find(row => row.kind === 'PAYMENT')).toMatchObject({
        canImport: false, canImportAsCredit: false
      });
      expect(started.preview.valueComparison.file.reportedTotalAmount).toBe('47.00');
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
      await expect(service.get({ ...context, userId: userId + 1 }, 2026, 8)).rejects.toMatchObject({ status: 403 });
      await expect(service.analyzeValues(context, id, revision)).rejects.toMatchObject({ status: 403 });
      const selection = [{ itemId: item.id, description: 'Material de escritório', categoryId }];
      jest.mocked(cardApi.readCardBill).mockResolvedValueOnce({ ...bill, movements: [{ ...purchase, amount: '70.00' }] });
      await expect(service.commit(context, id, revision, selection)).rejects.toMatchObject({ status: 409 });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
      const committed = await service.commit(context, id, revision, selection);
      expect(committed.commitResult.summary.createdCount).toBe(1);
      const records = await prisma.financialTransaction.findMany({ where: { companyId }, include: { creditCardDescriptionHistory: true } });
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ description: 'Material de escritório', installmentNumber: 3,
        totalInstallments: 6, importSourceType: 'OPEN_FINANCE', openFinanceCardMovementKey: item.id,
        creditCardDescriptionHistory: { sourceDescription: 'Loja', openFinance: { categoryId: '123' } } });
      await expect(service.commit(context, id, revision, selection)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      const replay = await service.start(context, input);
      expect(replay.session.id).toBe(id);
      expect(replay.preview.items.find(row => row.id === item.id)?.progress.resolution).toBe('IMPORTED');
      await service.reset(context, id, replay.session.revision);
      const next = await service.start(context, input);
      const manual = next.preview.items.find(row => row.id === item.id)!;
      expect(manual).toMatchObject({ status: 'SIMILAR', operationalMatchState: 'UNCONFIRMED', progress: { resolution: 'PENDING' } });
      const confirmed = await service.decide(context, next.session.id, manual.id, {
        expectedRevision: next.session.revision, decision: 'CONFIRM_EXISTING', transactionIds: [records[0].id]
      });
      expect(confirmed.preview.items.find(row => row.id === item.id)?.progress.resolution).toBe('CONFIRMED_EXISTING');
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);
    });

    it('refreshes only the saved Open Finance bill and binds confirmation to the reviewed bank data', async () => {
      const service = CreditCardReconciliationSessionService;
      const { session, preview } = await service.start(context, input);
      const item = preview.items.find(row => row.kind === 'INSTALLMENT')!;
      const imported = await service.commit(context, session.id, session.revision, [
        { itemId: item.id, description: 'Material de escritório', categoryId }
      ]);
      const request = { sourceType: input.sourceType, expectedRevision: imported.session.revision };
      const saved = await prisma.creditCardReconciliationItem.findFirstOrThrow({
        where: { sessionId: session.id, sourceItemId: item.id }, include: { transactions: true, descriptionHistory: true }
      });
      expect(saved.descriptionHistory?.sourceDescription).toBe('Loja');
      const read = jest.mocked(cardApi.readCardBill);
      read.mockClear();
      await expect(service.refresh({ ...context, userId: userId + 1 }, session.id, request))
        .rejects.toMatchObject({ status: 403 });
      expect(read).not.toHaveBeenCalled();
      await expect(service.refresh(context, session.id, request)).resolves.toMatchObject({ unchanged: true });

      const extra = { ...purchase, id: 'coffee', description: 'Café', amount: '9.00',
        installmentNumber: null, totalInstallments: null, purchaseDate: null };
      const updated = { ...bill, bill: { ...bill.bill, totalAmount: '56.00' }, movements: [extra, ...bill.movements] };
      read.mockResolvedValue(updated);
      const plan = await service.refresh(context, session.id, request);
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ userId, companyId, accountId }), input.billKey);
      expect(plan).toMatchObject({
        unchanged: false, summary: { preservedCount: 1, addedCount: 1, changedCount: 0, removedCount: 0 },
        changes: [{ kind: 'ADDED', after: { description: 'Café' } }]
      });
      const confirm = { ...request, previewToken: plan.previewToken };
      read.mockResolvedValueOnce({ ...updated, movements: [{ ...extra, amount: '10.00' }, ...bill.movements] });
      await expect(service.refresh(context, session.id, confirm)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      expect(await service.get(context, 2026, 8)).toMatchObject({
        session: { revision: request.expectedRevision }, progress: { totalCount: 2, importedCount: 1 }
      });
      const applied = await service.refresh(context, session.id, confirm);
      expect(applied.progress).toMatchObject({ totalCount: 3, importedCount: 1, pendingCount: 1 });
      expect(applied.preview.items.find(row => row.id === item.id)?.progress.resolution).toBe('IMPORTED');
      expect(await prisma.creditCardReconciliationItem.findUniqueOrThrow({
        where: { id: saved.id }, include: { transactions: true, descriptionHistory: true }
      })).toMatchObject({ sourceItemId: item.id, transactions: saved.transactions, descriptionHistory: saved.descriptionHistory });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);

      const added = applied.preview.items.find(row => row.sourceDescription === 'Café')!;
      expect(added.progress.resolution).toBe('PENDING');
      const result = await service.commit(context, session.id, applied.session.revision, [
        { itemId: added.id, description: 'Café da manhã', categoryId }
      ]);
      expect(result.progress).toMatchObject({ importedCount: 2, pendingCount: 0 });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(2);
    });

    it('suggests the most frequent category for the Cash name on an Open Finance purchase and refreshes it on resume', async () => {
      const service = CreditCardReconciliationSessionService;
      const description = 'Estacionamento do centro';
      const bank = await prisma.financialAccount.create({ data: { name: 'Conta', type: 'CHECKING', companyId } });
      const frequent = await prisma.financialCategory.create({ data: { name: 'Estacionamento', type: 'EXPENSE', companyId } });
      const july = await service.start(context, {
        sourceType: 'NUBANK_CSV', targetReferenceYear: 2026, targetReferenceMonth: 7,
        fileName: 'julho.csv', fileBase64: nubankFile([['2026-07-04', purchase.description, '19,00']])
      });
      await service.commit(context, july.session.id, july.session.revision,
        [{ itemId: july.preview.items[0].id, action: 'IMPORT', description, categoryId }]);
      const august = await service.start(context, input);
      const expense = august.preview.items.find(row => row.canImport)!;
      expect(expense).toMatchObject({ suggestedDescription: description, categorySuggestion: {
        categoryId, descriptionFrequency: 1, reason: 'Categoria usada em 1 lançamento com esta descrição.'
      } });
      await prisma.financialTransaction.createMany({
        data: Array.from({ length: 6 }, (_, i) => ({
          companyId, createdBy: userId, description, type: 'EXPENSE' as const, fromAccountId: bank.id,
          categoryId: frequent.id, date: new Date(Date.UTC(2026, 0, i + 1)), amount: 12
        }))
      });
      const refreshed = await service.get(context, 2026, 8);
      expect(refreshed.preview!.items.find(row => row.id === expense.id)).toMatchObject({
        suggestedDescription: description, progress: { resolution: 'PENDING' }, matchedTransactions: [],
        categorySuggestion: {
          source: 'HISTORY', categoryId: frequent.id, categoryName: frequent.name, descriptionFrequency: 6
        }
      });
      const stored = await prisma.creditCardReconciliationItem.findFirstOrThrow({
        where: { sessionId: august.session.id, sourceItemId: expense.id }
      });
      expect(stored.snapshot).not.toHaveProperty('categorySuggestion.descriptionFrequency');
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(7);
    });

    it.each([false, true])('links a fixed charge without changing the reviewed Cash amount (legacy key missing: %s)', async legacy => {
      const service = CreditCardReconciliationSessionService;
      const closingDate = new Date('2026-08-10T12:00:00Z');
      const template = await prisma.recurringTransaction.create({ data: {
        description: 'Assinatura', amount: 68.75, type: 'EXPENSE', frequency: 'MONTHLY',
        startDate: new Date('2026-01-01T12:00:00Z'), nextDueDate: closingDate,
        fromAccountId: accountId, categoryId, companyId, createdBy: userId
      } });
      const occurrenceKey = `${template.id}:2026-08`;
      const where = { companyId, recurringTransactionId: template.id };
      try {
        const { transaction } = await FixedTransactionService.materializeOccurrence({
          companyId, userId, templateId: template.id, occurrenceDate: closingDate
        });
        if (legacy) {
          await prisma.financialTransaction.update({ where: { id: transaction.id }, data: { occurrenceKey: null } });
        }
        const original = await prisma.financialTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
        expect(original.occurrenceKey).toBe(legacy ? null : occurrenceKey);
        jest.mocked(cardApi.readCardBill).mockResolvedValue({
          ...bill, bill: { ...bill.bill, totalAmount: '68.75' },
          movements: [{ ...purchase, description: 'Assinatura mensal', amount: '68.76',
            purchaseDate: null, installmentNumber: null, totalInstallments: null }]
        });
        const started = await service.start(context, input);
        const { id, revision } = started.session;
        const itemId = started.preview.items[0].id;
        const selection = {
          itemId, action: 'LINK_FIXED' as const, fixedTemplateId: template.id, occurrenceKey,
          fixedTransactionId: original.id, keepCashAmount: '68.75'
        };
        const claims = () => prisma.creditCardReconciliationItemTransaction.count({ where: { transactionId: original.id } });
        const expectUnchanged = async () => {
          expect(await prisma.financialTransaction.findMany({ where: { companyId } })).toEqual([original]);
          const detail = await CreditCardInvoiceService.getInvoiceById(original.creditCardInvoiceId!, companyId);
          expect(detail!.totalAmount).toBe('68.75');
          expect(detail!.transactions.map(row => row.id)).toEqual([original.id]);
          expect((await prisma.financialAccount.findUniqueOrThrow({ where: { id: accountId } })).balance.toString()).toBe('-68.75');
        };

        // A stale or tampered amount must never become an instruction to change the transaction.
        const stale = await service.commit(context, id, revision, [{ ...selection, keepCashAmount: '68.74' }]);
        expect(stale.commitResult.results[0].status).toBe('FAILED');
        expect(stale.preview.items[0].progress.resolution).toBe('PENDING');
        expect(await claims()).toBe(0);
        expect(await prisma.creditCardRecurringDescriptionAlias.count({ where: { fixedTemplateId: template.id } })).toBe(0);
        await expectUnchanged();

        const saved = await service.commit(context, id, stale.session.revision, [selection]);
        expect(saved.commitResult.summary).toMatchObject({ linkedFixedCount: 1, createdCount: 0, failedCount: 0 });
        expect(saved.commitResult.results[0]).toMatchObject({
          status: 'LINKED_FIXED', createdTransactionIds: [],
          linkedFixed: { transactionId: original.id, amountChanged: false, keptCashAmount: '68.75' }
        });
        const reopened = await service.get(context, 2026, 8);
        expect(reopened.preview!.items[0]).toMatchObject({
          amount: '68.76', progress: {
            resolution: 'LINKED_FIXED', transactionIds: [original.id],
            resolutionData: { mode: 'MATERIALIZED_FIXED', fixedTemplateId: template.id, occurrenceKey,
              keptCashAmount: '68.75', amountChanged: false }
          }
        });
        expect(reopened.preview!.valueComparison).toMatchObject({
          file: { reportedTotalAmount: '68.75', comparableAmount: '68.76' },
          zenit: { totalAmount: '68.75' }, differenceAmount: '-0.01'
        });
        expect(await claims()).toBe(1);
        await expectUnchanged();

        const unlinked = await service.decide(context, id, itemId,
          { expectedRevision: reopened.session!.revision, decision: 'UNLINK_FIXED' });
        expect(unlinked.preview.items[0].progress.resolution).toBe('PENDING');
        expect(await claims()).toBe(0);
        await expectUnchanged();
        const relinked = await service.commit(context, id, unlinked.session.revision, [selection]);
        expect(relinked.preview.items[0].progress.resolution).toBe('LINKED_FIXED');
        expect(await claims()).toBe(1);
        await expectUnchanged();
      } finally {
        await prisma.financialTransaction.deleteMany({ where });
        await prisma.recurringTransaction.delete({ where: { id: template.id } });
      }
    });

    it('keeps distinct charges of equal value and waits for a credit to be reviewed', async () => {
      const service = CreditCardReconciliationSessionService;
      const other = { ...purchase, id: 'purchase-2' };
      const refund = { ...bill.movements[1], id: 'refund', description: 'Reembolso', operationType: 'ESTORNO' };
      jest.mocked(cardApi.readCardBill).mockResolvedValue({ ...bill, movements: [purchase, other, refund] });
      const { session, preview } = await service.start(context, input);
      const charges = preview.items.filter(row => row.canImport);
      const committed = await service.commit(context, session.id, session.revision,
        charges.map(row => ({ itemId: row.id, description: 'Loja', categoryId })));
      expect(committed.commitResult.summary.createdCount).toBe(2);
      expect(committed.progress.pendingCount).toBe(1);
      await expect(service.updateStatus(context, session.id, committed.session.revision, 'COMPLETED'))
        .rejects.toThrow(/pendente/);
    });

    it('uses the due month and rejects a mismatched bill or a replaced link', async () => {
      const service = CreditCardReconciliationSessionService;
      await expect(service.start(context, { ...input, targetReferenceMonth: 7 })).rejects.toThrow(/vencimento/);
      await prisma.financialAccount.update({ where: { id: accountId }, data: { statementClosingDay: 25 } });
      const started = await service.start(context, { ...input, targetReferenceMonth: 7 });
      const item = started.preview.items.find(row => row.kind === 'INSTALLMENT')!;
      await prisma.cashOpenFinanceLink.update({ where: { accountId }, data: { remoteAccountId: 'another' } });
      await expect(service.commit(context, started.session.id, started.session.revision,
        [{ itemId: item.id, description: 'Teste', categoryId }])).rejects.toMatchObject({ status: 409 });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
    });
  });

  it('persists and resumes an OFX session, imports its purchase once and excludes its payment', async () => {
    const fileBase64 = creditCardOfx([
      { id: 'purchase-1', date: '20260805120000[-3:BRT]', amount: '-45.90', description: 'Mercado' },
      { id: 'payment-1', date: '20260806120000[-3:BRT]', amount: '80.00', description: 'Pagamento recebido' }
    ], { endDate: '20260831120000[-3:BRT]' }).toString('base64');
    const input = {
      sourceType: 'NUBANK_OFX' as const,
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'invoice.ofx'
    };
    const started = await CreditCardReconciliationSessionService.start(context, input);
    expect(started.session.sourceType).toBe('NUBANK_OFX');
    expect(started.preview.valueComparison.file.reportedTotalAmount).toBeNull();
    expect(started.preview.items[0]).toMatchObject({ direction: 'DEBIT', amount: '45.9', canImport: true });
    expect(started.preview.items[1]).toMatchObject({ kind: 'PAYMENT', canImport: false, canImportAsCredit: false });

    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      [{ itemId: started.preview.items[0].id, action: 'IMPORT', description: 'Mercado', categoryId }]
    );
    expect(committed.commitResult.summary.createdCount).toBe(1);
    const transaction = await prisma.financialTransaction.findFirstOrThrow({ where: { companyId, fromAccountId: accountId } });
    expect(transaction.importSourceType).toBe('NUBANK_OFX');
    expect(transaction.amount.toString()).toBe('45.9');
    expect(transaction.type).toBe(TransactionType.EXPENSE);

    const resumed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(resumed.session!.sourceType).toBe('NUBANK_OFX');
    expect(resumed.progress!.importedCount).toBe(1);
    const replay = await CreditCardReconciliationSessionService.start(context, input);
    expect(replay.session).toMatchObject({ id: started.session.id, revision: committed.session.revision });
    expect(replay.progress.importedCount).toBe(1);
    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);
  });

  it('uses the last explicit name immediately within a statement and across visible bank and card accounts', async () => {
    const merchant = 'sem*Parar*Abastece';
    const bank = await prisma.financialAccount.create({
      data: { name: 'Conta corrente', type: 'CHECKING', companyId, balance: 1000 }
    });
    const bankContext = { ...context, accountId: bank.id, role: 'ADMIN' };
    const month = '2026-12';
    const bankRow = await prisma.bankStatementItem.create({
      data: { accountId: bank.id, identityKey: 'movement-1', date: new Date('2026-12-03'), amount: -42,
        description: merchant, normalizedDescription: normalizeDescription(merchant) }
    });
    const cardInput = {
      sourceType: 'NUBANK_CSV' as const, targetReferenceYear: 2026, targetReferenceMonth: 12, fileName: 'dezembro.csv',
      fileBase64: nubankFile([['2026-11-22', merchant, '283,93'], ['2026-11-18', merchant, '307,38']])
    };
    const started = await CreditCardReconciliationSessionService.start(context, cardInput);
    const first = started.preview.items.find(item => item.amount === '283.93')!;
    const second = started.preview.items.find(item => item.amount === '307.38')!;
    expect(second.suggestedDescription).toBeNull();
    const imported = await CreditCardReconciliationSessionService.commit(context, started.session.id, started.session.revision,
      [{ itemId: first.id, action: 'IMPORT', description: 'Sem Parar', categoryId }]);
    const remaining = imported.preview.items.find(item => item.id === second.id)!;
    expect(remaining).toMatchObject({ suggestedDescription: 'Sem Parar', progress: { resolution: 'PENDING' } });
    expect(remaining.matchedTransactions).toHaveLength(0);
    expect(await BankReconciliationService.suggestCreateDescription(bankContext, month, bankRow.id))
      .toEqual({ suggestedDescription: 'Sem Parar' });

    const bankChoice = await BankReconciliationService.create(bankContext, month, {
      itemIds: [bankRow.id], description: 'Abastecimento Sem Parar', categoryId, effectiveDate: '2026-12-03'
    });
    const refreshed = await CreditCardReconciliationSessionService.get(context, 2026, 12);
    expect(refreshed.preview!.items.find(item => item.id === second.id)).toMatchObject({
      suggestedDescription: 'Abastecimento Sem Parar', progress: { resolution: 'PENDING' }, matchedTransactions: []
    });
    const cash = await prisma.ecosystemApp.findUniqueOrThrow({ where: { appKey: 'ZENIT_CASH' } });
    const restricted = await prisma.user.create({ data: {
      name: 'Consulta do cartão', email: `card-only-${companyId}@test.invalid`, password: 'test-only',
      companies: { create: { companyId, role: 'USER', manageFinancialAccounts: true } },
      appGrants: { create: { companyId, appId: cash.id } },
      financialAccountAccess: { create: { companyId, financialAccountId: accountId, grantedBy: userId } }
    } });
    try {
      const limited = await CreditCardReconciliationSessionService.get({ ...context, userId: restricted.id }, 2026, 12);
      expect(limited.preview!.items.find(item => item.id === second.id)?.suggestedDescription).toBe('Sem Parar');
    } finally {
      await prisma.userCompany.deleteMany({ where: { userId: restricted.id } });
      await prisma.user.delete({ where: { id: restricted.id } });
    }
    await BankReconciliationService.undo(bankContext, month, bankChoice.groupId, 'Desfazer escolha');
    expect(await BankReconciliationService.suggestCreateDescription(bankContext, month, bankRow.id))
      .toEqual({ suggestedDescription: 'Sem Parar' });
    await CreditCardReconciliationSessionService.reset(context, started.session.id, imported.session.revision);
    const restarted = await CreditCardReconciliationSessionService.start(context, cardInput);
    expect(restarted.preview.items.find(item => item.id === first.id)?.progress.resolution).toBe('CONFIRMED_EXISTING');
    expect(restarted.preview.items.find(item => item.id === second.id)).toMatchObject({
      suggestedDescription: 'Sem Parar', progress: { resolution: 'PENDING' }, matchedTransactions: []
    });
  });

  describe('description and category from previous invoices', () => {
    const merchant = 'MP*PADOCAVILA';

    function startCsv(month: number, amount: string) {
      const day = `2026-${String(month).padStart(2, '0')}-04`;
      return CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_CSV', targetReferenceYear: 2026, targetReferenceMonth: month,
        fileName: 'fatura.csv', fileBase64: nubankFile([[day, merchant, amount]])
      });
    }

    function startOfx(month: number, target = context, year = 2026) {
      const date = `${year}${String(month).padStart(2, '0')}04`;
      return CreditCardReconciliationSessionService.start(target, {
        sourceType: 'NUBANK_OFX', targetReferenceYear: year, targetReferenceMonth: month,
        fileName: 'fatura.ofx', fileBase64: creditCardOfx([
          { id: 'debit', date, amount: '-32.50', description: merchant }
        ]).toString('base64')
      });
    }

    async function addInvoicePurchases(month: number, descriptions: string[], amount: number) {
      const invoice = await prisma.creditCardInvoice.create({
        data: {
          accountId, referenceYear: 2026, referenceMonth: month,
          closingDate: new Date(Date.UTC(2026, month - 1, 10, 12)),
          dueDate: new Date(Date.UTC(2026, month - 1, 15, 12))
        }
      });
      return Promise.all(descriptions.map(description => prisma.financialTransaction.create({
        data: {
          description, amount, date: new Date(Date.UTC(2026, month - 1, 4, 12)),
          type: TransactionType.EXPENSE, status: TransactionStatus.COMPLETED,
          fromAccountId: accountId, creditCardInvoiceId: invoice.id, categoryId, companyId, createdBy: userId
        }
      })));
    }

    it('suggests a manually confirmed CSV link on another OFX invoice and withdraws it when undone', async () => {
      const [chosen] = await addInvoicePurchases(8, ['Padaria da Vila', 'Outra despesa'], 19);
      const first = await startCsv(8, '19,00');
      const firstId = first.preview.items[0].id;
      const confirmed = await CreditCardReconciliationSessionService.decide(context, first.session.id, firstId, {
        expectedRevision: first.session.revision, decision: 'CONFIRM_EXISTING', transactionIds: [chosen.id]
      });
      const [newPurchase] = await addInvoicePurchases(9, ['Padaria da Vila', 'Despesa do mesmo valor'], 32.5);
      const second = await startOfx(9);
      const suggested = second.preview.items[0];
      const decisionTime = confirmed.preview.items[0].progress.resolvedAt;
      expect(decisionTime).toBeInstanceOf(Date);
      expect(suggested.historyOptions).toEqual([
        { description: 'Padaria da Vila', categoryId, categoryName: 'Compras', count: 1,
          lastConfirmedAt: decisionTime.toISOString() }
      ]);
      const currentMatch = suggested.matchedTransactions.find(match => match.id === newPurchase.id);
      expect(currentMatch).toBeDefined();
      expect(suggested.historySuggestedMatchKey).toBe(currentMatch!.matchKey);
      expect(suggested.matchedTransactions).toHaveLength(2);
      expect(second.progress.confirmedExistingCount).toBe(0);

      await CreditCardReconciliationSessionService.decide(context, first.session.id, firstId, {
        expectedRevision: confirmed.session.revision, decision: 'UNCONFIRM_EXISTING'
      });
      const refreshed = await CreditCardReconciliationSessionService.get(context, 2026, 9);
      expect(refreshed.preview!.items[0].historyOptions ?? []).toEqual([]);
      expect(refreshed.preview!.items[0].suggestedDescription).toBeNull();
      expect(refreshed.preview!.items[0].historySuggestedMatchKey).toBeFalsy();
      expect(refreshed.preview!.items[0].categorySuggestion.fromConfirmedHistory).not.toBe(true);
    });

    it('uses bank confirmations for a date-divergent card suggestion without saving a decision or exposing the name after undo', async () => {
      const bank = await prisma.financialAccount.create({ data: { name: 'Banco', type: 'CHECKING', companyId, balance: 1000 } });
      const bankContext = { ...context, accountId: bank.id, role: 'ADMIN' };
      const description = 'Padaria da Vila';
      const groups = [];
      for (const day of ['2026-08-05', '2026-08-07']) {
        const row = await prisma.bankStatementItem.create({ data: {
          accountId: bank.id, identityKey: day, description: merchant, normalizedDescription: normalizeDescription(merchant),
          date: new Date(day), amount: -20
        } });
        groups.push(await BankReconciliationService.create(bankContext, '2026-08', {
          itemIds: [row.id], description, categoryId, effectiveDate: day
        }));
      }
      const purchases = await addInvoicePurchases(9, ['Outra compra', description], 32.5);
      await prisma.financialTransaction.updateMany({ where: { id: { in: purchases.map(t => t.id) } },
        data: { date: new Date('2026-09-05T12:00:00Z') } });
      const workspace = await startOfx(9);
      const preview = workspace.preview.items[0];
      expect(preview).toMatchObject({
        status: 'SIMILAR', reason: 'DATE_DIVERGENCE', historySuggestedMatchKey: 'transaction:' + purchases[1].id,
        matchHistoryReason: expect.stringContaining('2 de 2'), suggestedDescription: description,
        categorySuggestion: { categoryId }, progress: { resolution: 'PENDING' }
      });
      expect(preview.matchedTransactions.map(t => t.id)).toEqual([purchases[1].id, purchases[0].id]);
      const stored = await prisma.creditCardReconciliationItem.findFirstOrThrow({ where: { sessionId: workspace.session.id } });
      expect(stored.snapshot).not.toHaveProperty('matchHistoryReason');
      expect(stored.snapshot).not.toHaveProperty('descriptionHistoryReason');
      expect(workspace.progress.confirmedExistingCount).toBe(0);
      for (const group of groups) await BankReconciliationService.undo(bankContext, '2026-08', group.groupId, 'Teste');
      const after = await CreditCardReconciliationSessionService.get(context, 2026, 9);
      expect(after.preview!.items[0]).toMatchObject({
        status: 'SIMILAR', reason: 'DATE_DIVERGENCE', historySuggestedMatchKey: null,
        suggestedDescription: null, progress: { resolution: 'PENDING' }
      });
    });

    it('uses two confirmed card purchases to rank an existing bank expense in both views, without changing confidence', async () => {
      const description = 'Padaria da Vila';
      for (const month of [8, 9]) {
        const started = await startCsv(month, '21,40');
        await CreditCardReconciliationSessionService.commit(context, started.session.id, started.session.revision,
          [{ itemId: started.preview.items[0].id, action: 'IMPORT', description, categoryId }]);
      }
      const bank = await prisma.financialAccount.create({ data: { name: 'Banco', type: 'CHECKING', companyId, balance: 1000 } });
      const bankContext = { ...context, accountId: bank.id, role: 'ADMIN' };
      const item = await prisma.bankStatementItem.create({ data: {
        accountId: bank.id, identityKey: 'OF:test', description: merchant, normalizedDescription: normalizeDescription(merchant),
        date: new Date('2026-10-05'), amount: -19
      } });
      for (const name of [description, 'Outra compra']) {
        await prisma.financialTransaction.create({ data: { description: name, amount: 19, date: new Date('2026-10-06'),
          type: 'EXPENSE', fromAccountId: bank.id, categoryId, companyId, createdBy: userId } });
      }
      expect(await BankReconciliationService.suggestCreateDescription(bankContext, '2026-10', item.id)).toMatchObject({
        suggestedDescription: description, suggestedCategoryId: categoryId, historyReason: expect.stringContaining('2 de 2')
      });
      for (const strategy of ['classic', 'guided'] as const) {
        const review = await BankReconciliationService.candidatesBatch(bankContext, '2026-10', [item.id], false, strategy);
        const options = review.results[0].candidates;
        expect(options).toHaveLength(2);
        expect(options[0]).toMatchObject({
          historyReason: expect.stringContaining('2 de 2'), transactions: [{ description }], confidence: { level: 'MEDIUM_LOW' }
        });
        expect(options[1].historyReason).toBeUndefined();
      }
      expect(await prisma.bankStatementItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ activeGroupId: null });
    });

    it('keeps recent alternatives after reset but suggests the consistent name and its category', async () => {
      const otherCategory = await prisma.financialCategory.create({
        data: { name: 'Refeições', type: 'EXPENSE', companyId }
      });
      const choices = [
        { description: 'Pão do café', categoryId, categoryName: 'Compras' },
        { description: 'Almoço na padaria', categoryId: otherCategory.id, categoryName: 'Refeições' }
      ];
      const lastConfirmedAt = new Map<string, string>();
      for (const [month, choice] of [[11, choices[0]], [12, choices[0]], [10, choices[1]]] as const) {
        const started = await startCsv(month, '21,40');
        const committed = await CreditCardReconciliationSessionService.commit(
          context, started.session.id, started.session.revision,
          [{ itemId: started.preview.items[0].id, action: 'IMPORT', description: choice.description, categoryId: choice.categoryId }]
        );
        expect(committed.commitResult.summary.createdCount).toBe(1);
        const decisionTime = committed.preview.items[0].progress.resolvedAt;
        expect(decisionTime).toBeInstanceOf(Date);
        lastConfirmedAt.set(choice.description, decisionTime.toISOString());
        await CreditCardReconciliationSessionService.reset(context, started.session.id, committed.session.revision);
      }

      const earlier = await startOfx(8);
      expect(earlier.preview.items[0].historyOptions ?? []).toEqual([]);
      const later = await startOfx(1, context, 2027);
      const options = later.preview.items[0].historyOptions;
      expect(options).toEqual([
        { ...choices[1], count: 1, lastConfirmedAt: lastConfirmedAt.get(choices[1].description) },
        { ...choices[0], count: 2, lastConfirmedAt: lastConfirmedAt.get(choices[0].description) }
      ]);
      expect(later.preview.items[0]).toMatchObject({
        suggestedDescription: choices[0].description, descriptionHistoryReason: expect.stringContaining('2 de 3'),
        categorySuggestion: { categoryId }
      });
      expect(later.preview.items[0].historySuggestedMatchKey).toBeFalsy();
      const otherCard = await prisma.financialAccount.create({
        data: {
          name: 'Segundo cartão', type: 'CREDIT_CARD', bankCode: 'NUBANK', bankName: 'Nubank',
          balance: 0, creditLimit: 500, statementClosingDay: 10, statementDueDay: 15, companyId
        }
      });
      const isolated = await startOfx(1, { ...context, accountId: otherCard.id }, 2027);
      expect(isolated.preview.items[0].historyOptions ?? []).toEqual([]);
    });
  });

  it('imports a purchase and its tax separately when Nubank reuses the FITID, including on reupload', async () => {
    const date = '20260805120000[-3:BRT]';
    const purchase = { id: 'shared-id', date, amount: '-60.00', description: 'Loja de exemplo' };
    const tax = { id: 'shared-id', date, amount: '-2.10', description: 'IOF de compra internacional' };
    const input = {
      sourceType: 'NUBANK_OFX' as const,
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileName: 'fatura.ofx',
      fileBase64: creditCardOfx([purchase, tax]).toString('base64')
    };
    const started = await CreditCardReconciliationSessionService.start(context, input);
    expect(started.preview.items.map(item => item.kind)).toEqual(['PURCHASE', 'TAX']);
    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      started.preview.items.map(item => ({
        itemId: item.id, action: 'IMPORT', description: item.sourceDescription, categoryId
      }))
    );
    expect(committed.commitResult.summary.createdCount).toBe(2);

    const replaced = await CreditCardReconciliationSessionService.start(context, {
      ...input,
      fileBase64: creditCardOfx([tax, purchase]).toString('base64'),
      replace: true,
      expectedSessionId: started.session.id,
      expectedRevision: committed.session.revision
    });
    expect(replaced.progress.confirmedExistingCount).toBe(2);
    const transactions = await prisma.financialTransaction.findMany({
      where: { companyId, fromAccountId: accountId }, orderBy: { amount: 'asc' }
    });
    expect(transactions.map(transaction => transaction.amount.toString())).toEqual(['2.1', '60']);
  });

  it('reconciles a purchase already imported from CSV when the invoice file is replaced by OFX', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'invoice.csv'
    });
    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      [{ itemId: started.preview.items[0].id, action: 'IMPORT', description: 'Compra ja categorizada', categoryId }]
    );
    const transaction = await prisma.financialTransaction.findFirstOrThrow({ where: { companyId, fromAccountId: accountId } });
    const fileBase64 = creditCardOfx([
      { id: 'same-purchase', date: '20260805120000[-3:BRT]', amount: '-45.90', description: 'Mercado' }
    ]).toString('base64');
    const replaced = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_OFX',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'invoice.ofx',
      replace: true,
      expectedSessionId: started.session.id,
      expectedRevision: committed.session.revision
    });

    expect(replaced.session).toMatchObject({ id: started.session.id, sourceType: 'NUBANK_OFX' });
    expect(replaced.preview.items[0].matchedTransactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: transaction.id })
    ]));
    expect(replaced.progress.confirmedExistingCount).toBe(1);
    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);
    expect((await prisma.financialTransaction.findUniqueOrThrow({ where: { id: transaction.id } })).description)
      .toBe('Compra ja categorizada');
  });

  it('restricts Nubank OFX to a Nubank card in the authorized company', async () => {
    const input = {
      sourceType: 'NUBANK_OFX' as const,
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: creditCardOfx([
        { id: 'purchase-1', date: '20260805120000[-3:BRT]', amount: '-45.90', description: 'Mercado' }
      ]).toString('base64'),
      fileName: 'invoice.ofx'
    };
    await expect(CreditCardReconciliationSessionService.start(
      { ...context, companyId: companyId + 100000 }, input
    )).rejects.toThrow();
    await prisma.financialAccount.update({
      where: { id: accountId }, data: { bankCode: 'BRADESCO', bankName: 'Bradesco' }
    });
    await expect(CreditCardReconciliationSessionService.start(context, input))
      .rejects.toThrow('Fonte de conciliacao incompativel com o banco do cartao');
    expect(await prisma.creditCardReconciliationSession.count({ where: { accountId } })).toBe(0);
    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
  });

  describe('manual statement refresh', () => {
    const service = CreditCardReconciliationSessionService;
    const csv = { sourceType: 'NUBANK_CSV' as const, fileName: 'agosto.csv' };
    const target = { targetReferenceYear: 2026, targetReferenceMonth: 8 };

    it.each(['CAIXA_PDF', 'BRADESCO_CSV'] as const)('updates the open %s statement with a new export date', async sourceType => {
      const caixa = sourceType === 'CAIXA_PDF';
      await prisma.financialAccount.update({
        where: { id: accountId }, data: {
          bankCode: caixa ? 'CAIXA_ECONOMICA_FEDERAL' : 'BRADESCO',
          bankName: caixa ? 'Caixa Econômica Federal' : 'Bradesco'
        }
      });
      function statement(newer: boolean) {
        const date = newer ? '05/08/2026' : '04/08/2026';
        const total = newer ? '41,00' : '25,00';
        const lines = caixa ? [
          `Total parcial (R$):\t${total}D`, `Cotação Dólar em ${date} (R$):\t5,3825`,
          'Seta  TESTE - 000000XXXXXX1234', 'Movimentações Nacionais em Reais (R$)',
          ...(newer ? ['05/08\tFARMACIA\t\t16,00'] : []), '02/08\tLIVRARIA\t\t25,00'
        ] : [
          `Data: ${date} 08:00:00`, 'TESTE ;;; 1234', 'Data;Histórico;Valor(US$);Valor(R$);',
          ...(newer ? ['05/08;FARMACIA;0,00;16,00'] : []), '02/08;LIVRARIA;0,00;25,00',
          `Total da fatura em Real: ;;;${total}`
        ];
        return { sourceType, fileName: caixa ? 'fatura.txt' : 'fatura.csv',
          fileBase64: Buffer.from(lines.join('\n'), caixa ? 'utf8' : 'latin1').toString('base64') };
      }
      const { session, preview } = await service.start(context, { ...target, ...statement(false) });
      const ignored = await service.decide(context, session.id, preview.items[0].id,
        { expectedRevision: session.revision, decision: 'IGNORE' });
      const request = { ...statement(true), expectedRevision: ignored.session.revision };
      const plan = await service.refresh(context, session.id, request);
      expect(plan.summary).toMatchObject({ preservedCount: 1, addedCount: 1 });
      const result = await service.refresh(context, session.id, { ...request, previewToken: plan.previewToken });
      expect(result.preview.items.map(row => row.progress.resolution)).toEqual(['PENDING', 'IGNORED']);
    });

    it('rejects a different OFX card or unrelated statement and follows a charge by FITID', async () => {
      const original = { id: 'original', date: '20260804', amount: '-37.00', description: 'Livraria' };
      const other = { id: 'other', date: '20260805', amount: '-10.00', description: 'Padaria' };
      const ofx = (rows: typeof original[], card = 'first-card') => ({
        sourceType: 'NUBANK_OFX' as const, fileName: 'agosto.ofx',
        fileBase64: creditCardOfx(rows, { accountId: card, endDate: '20260810' }).toString('base64')
      });
      const { session, preview } = await service.start(context, { ...target, ...ofx([original]) });
      const ignored = await service.decide(context, session.id, preview.items[0].id,
        { expectedRevision: session.revision, decision: 'IGNORE' });
      const expectedRevision = ignored.session.revision;
      for (const unrelated of [ofx([original], 'second-card'), ofx([other])]) {
        await expect(service.refresh(context, session.id, { ...unrelated, expectedRevision }))
          .rejects.toMatchObject({ code: 'SESSION_FILE_CONFLICT' });
      }
      const request = { ...ofx([other, original]), expectedRevision };
      const { previewToken } = await service.refresh(context, session.id, request);
      const applied = await service.refresh(context, session.id, { ...request, previewToken });
      expect(applied.preview.items.map(item => item.progress.resolution)).toEqual(['PENDING', 'IGNORED']);
      expect(applied.preview.items[1].id).toBe(preview.items[0].id);
    });

    it('moves the original decisions with the CSV purchases, even when their source IDs swap', async () => {
      const rows: Array<[string, string, string]> = [
        ['2026-08-01', 'Padaria', '23,00'],
        ['2026-08-02', 'Taxi', '12,00'],
        ['2026-08-03', 'Livraria', '85,00'],
        ['2026-08-04', 'Café', '9,00'],
        ['2026-08-05', 'Cinema', '30,00']
      ];
      const { session, preview } = await service.start(context, { ...target, ...csv, fileBase64: nubankFile(rows) });
      const [bakery, taxi, books, coffee, cinema] = preview.items;
      const imported = await service.commit(context, session.id, session.revision, [
        { itemId: bakery.id, description: 'Pão de queijo', categoryId }
      ]);
      const invoice = await prisma.creditCardInvoice.findFirstOrThrow({ where: { accountId } });
      const selected = await prisma.financialTransaction.create({ data: {
        description: 'Livros', amount: 85, date: new Date('2026-08-03T12:00:00Z'),
        type: 'EXPENSE', status: 'COMPLETED', fromAccountId: accountId, creditCardInvoiceId: invoice.id,
        companyId, categoryId, createdBy: userId
      } });
      const confirmed = await service.decide(context, session.id, books.id, {
        expectedRevision: imported.session.revision, decision: 'CONFIRM_EXISTING', transactionIds: [selected.id]
      });
      let expectedRevision = confirmed.session.revision;
      for (const row of [taxi, coffee, cinema]) {
        const ignored = await service.decide(context, session.id, row.id, { expectedRevision, decision: 'IGNORE' });
        expectedRevision = ignored.session.revision;
      }
      const evidence = () => prisma.creditCardReconciliationItem.findMany({
        where: { sessionId: session.id }, orderBy: { position: 'asc' },
        include: { transactions: true, descriptionHistory: true }
      });
      const before = await evidence();
      const request = { ...csv, expectedRevision, fileBase64: nubankFile([
        rows[1], rows[0], ['2026-08-06', 'Mercado', '42,00'], rows[2], ['2026-08-04', 'Café', '11,00']
      ]) };
      const plan = await service.refresh(context, session.id, request);
      expect(plan.summary).toMatchObject({
        preservedCount: 3, unchangedCount: 3, addedCount: 1, changedCount: 1, removedCount: 1, ambiguousCount: 0
      });
      expect(plan.changes).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'REMOVED', before: expect.objectContaining({ description: 'Cinema' }) }),
        expect.objectContaining({ kind: 'CHANGED', after: expect.objectContaining({ description: 'Café' }) })
      ]));
      expect(await evidence()).toEqual(before);
      const confirm = { ...request, previewToken: plan.previewToken };
      const applied = await service.refresh(context, session.id, confirm);
      expect(applied.session).toMatchObject({ id: session.id, revision: expectedRevision + 1 });
      expect(applied.preview.items.map(row => [row.sourceDescription, row.progress.resolution])).toEqual([
        ['Taxi', 'IGNORED'], ['Padaria', 'IMPORTED'], ['Mercado', 'PENDING'],
        ['Livraria', 'CONFIRMED_EXISTING'], ['Café', 'PENDING']
      ]);
      const after = await evidence();
      expect(after[0].id).toBe(before[1].id);
      for (const [oldRow, newRow] of [[before[0], after[1]], [before[2], after[3]]]) {
        expect(oldRow.transactions).toHaveLength(1);
        expect(oldRow.descriptionHistory).not.toBeNull();
        expect(newRow).toMatchObject({
          id: oldRow.id, transactions: oldRow.transactions, descriptionHistory: oldRow.descriptionHistory
        });
      }
      await expect(service.refresh(context, session.id, confirm)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      expect((await service.get(context, 2026, 8)).progress).toMatchObject({
        importedCount: 1, ignoredCount: 1, confirmedExistingCount: 1, pendingCount: 2
      });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(2);
    });

    it('keeps the explicitly accepted cent when an updated CSV inserts another purchase first', async () => {
      const closingDate = new Date('2026-08-10T12:00:00Z');
      const template = await prisma.recurringTransaction.create({ data: {
        description: 'Assinatura', amount: 68.75, type: 'EXPENSE', frequency: 'MONTHLY',
        startDate: new Date('2026-01-01T12:00:00Z'), nextDueDate: closingDate,
        fromAccountId: accountId, categoryId, companyId, createdBy: userId
      } });
      try {
        const { transaction } = await FixedTransactionService.materializeOccurrence({
          companyId, userId, templateId: template.id, occurrenceDate: closingDate
        });
        const charge: [string, string, string] = ['2026-08-02', 'Assinatura mensal', '68,76'];
        const { session, preview } = await service.start(context, { ...target, ...csv, fileBase64: nubankFile([charge]) });
        const linked = await service.commit(context, session.id, session.revision, [{
          itemId: preview.items[0].id, action: 'LINK_FIXED', fixedTemplateId: template.id,
          occurrenceKey: `${template.id}:2026-08`, fixedTransactionId: transaction.id, keepCashAmount: '68.75'
        }]);
        expect(linked.progress.linkedFixedCount).toBe(1);
        const request = { ...csv, expectedRevision: linked.session.revision,
          fileBase64: nubankFile([['2026-08-03', 'Outra compra', '20,00'], charge]) };
        const { previewToken } = await service.refresh(context, session.id, request);
        const result = await service.refresh(context, session.id, { ...request, previewToken });
        expect(result.preview.items[1]).toMatchObject({
          amount: '68.76', progress: { resolution: 'LINKED_FIXED', transactionIds: [transaction.id],
            resolutionData: { keptCashAmount: '68.75', mode: 'MATERIALIZED_FIXED' } }
        });
        const expenses = await prisma.financialTransaction.findMany({ where: { companyId } });
        expect(expenses.map(row => row.amount.toString())).toEqual(['68.75']);
      } finally {
        await prisma.financialTransaction.deleteMany({ where: { companyId, recurringTransactionId: template.id } });
        await prisma.recurringTransaction.delete({ where: { id: template.id } });
      }
    });

    it('rechecks a linked Cash transaction before applying, including after a line was renumbered', async () => {
      const charge: [string, string, string] = ['2026-08-04', 'Café', '9,00'];
      const { session, preview } = await service.start(context, { ...target, ...csv, fileBase64: nubankFile([charge]) });
      const imported = await service.commit(context, session.id, session.revision, [
        { itemId: preview.items[0].id, description: 'Café da manhã', categoryId }
      ]);
      const transaction = await prisma.financialTransaction.findFirstOrThrow({ where: { companyId } });
      const request = {
        ...csv, expectedRevision: imported.session.revision,
        fileBase64: nubankFile([['2026-08-05', 'Padaria', '15,00'], charge])
      };
      const first = await service.refresh(context, session.id, request);
      expect(first.summary.preservedCount).toBe(1);
      await prisma.financialTransaction.update({ where: { id: transaction.id }, data: { amount: 12 } });
      await expect(service.refresh(context, session.id, { ...request, previewToken: first.previewToken }))
        .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      const next = await service.refresh(context, session.id, request);
      expect(next.summary).toMatchObject({ preservedCount: 0, changedCount: 1, addedCount: 1 });
      expect(next.changes).toContainEqual(expect.objectContaining({
        kind: 'CHANGED', reason: 'LINK_CHANGED',
        before: expect.objectContaining({ id: preview.items[0].id, resolution: 'IMPORTED' }),
        after: expect.objectContaining({ description: 'Café' })
      }));
      const applied = await service.refresh(context, session.id, { ...request, previewToken: next.previewToken });
      expect(applied.progress).toMatchObject({ importedCount: 0, pendingCount: 2 });
      const remaining = await prisma.financialTransaction.findMany({ where: { companyId } });
      expect(remaining.map(row => [row.id, row.amount.toString()])).toEqual([[transaction.id, '12']]);
    });

    it('rejects a different source, a stale revision, a completed review and a settled invoice', async () => {
      const source = { ...csv, fileBase64: nubankFile([['2026-08-04', 'Café', '9,00']]) };
      const { session, preview } = await service.start(context, { ...target, ...source });
      const request = { ...source, expectedRevision: session.revision };
      await expect(service.refresh(context, session.id, { ...request, sourceType: 'NUBANK_OFX' }))
        .rejects.toMatchObject({ code: 'SESSION_FILE_CONFLICT' });
      const ignored = await service.decide(context, session.id, preview.items[0].id,
        { expectedRevision: session.revision, decision: 'IGNORE' });
      await expect(service.refresh(context, session.id, request)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      const completed = await service.updateStatus(context, session.id, ignored.session.revision, 'COMPLETED');
      await expect(service.refresh(context, session.id, { ...source, expectedRevision: completed.session.revision }))
        .rejects.toMatchObject({ code: 'SESSION_COMPLETED' });
      const reopened = await service.updateStatus(context, session.id, completed.session.revision, 'OPEN');
      await prisma.creditCardInvoice.create({ data: {
        accountId, referenceYear: 2026, referenceMonth: 8, status: 'PAID', totalAmount: 0,
        closingDate: new Date('2026-08-10T12:00:00Z'), dueDate: new Date('2026-08-15T12:00:00Z')
      } });
      await expect(service.refresh(context, session.id, { ...source, expectedRevision: reopened.session.revision }))
        .rejects.toMatchObject({ code: 'SESSION_TARGET_PAID' });
    });
  });

  it('starts once per invoice, resumes the same hash without AI or revision changes, and replaces by exact CAS', async () => {
    const originalFile = nubankFile([['2026-08-05', 'Mercado', '45,90']]);
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: originalFile,
      fileName: 'original.csv'
    });
    expect(started.session).toMatchObject({ revision: 1, status: 'OPEN' });
    expect(started.progress).toMatchObject({ totalCount: 1, pendingCount: 1 });
    expect(CreditCardReconciliationCategorySuggestionService.suggestForItems).toHaveBeenCalledTimes(1);

    const ignored = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      started.preview.items[0].id,
      { expectedRevision: 1, decision: 'IGNORE' }
    );
    expect(ignored.session.revision).toBe(2);
    expect(ignored.progress).toMatchObject({ ignoredCount: 1, pendingCount: 0 });

    const replay = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: originalFile,
      fileName: 'renamed.csv'
    });
    expect(replay.session).toMatchObject({ id: started.session.id, revision: 2, fileName: 'original.csv' });
    expect(replay.progress.ignoredCount).toBe(1);
    expect(CreditCardReconciliationCategorySuggestionService.suggestForItems).toHaveBeenCalledTimes(1);

    await expect(CreditCardReconciliationSessionService.start(context, {
      sourceType: 'BRADESCO_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: originalFile,
      fileName: 'same-bytes-other-source.csv'
    })).rejects.toMatchObject({ code: 'SESSION_FILE_CONFLICT' });

    const replacementFile = nubankFile([['2026-08-06', 'Farmacia', '20,00']]);
    await expect(CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: replacementFile,
      fileName: 'replacement.csv'
    })).rejects.toMatchObject({ code: 'SESSION_FILE_CONFLICT' });

    await expect(CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: replacementFile,
      fileName: 'replacement.csv',
      replace: true,
      expectedSessionId: started.session.id + 1,
      expectedRevision: 2
    })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

    const replaced = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: replacementFile,
      fileName: 'replacement.csv',
      replace: true,
      expectedSessionId: started.session.id,
      expectedRevision: 2
    });
    expect(replaced.session).toMatchObject({ id: started.session.id, revision: 3, fileName: 'replacement.csv' });
    expect(replaced.progress).toMatchObject({ ignoredCount: 0, pendingCount: 1 });
  });

  it('persists imported progress, enforces revision CAS, completes and resets without deleting financial transactions', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'invoice.csv'
    });
    const itemId = started.preview.items[0].id;
    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      1,
      [{ itemId, action: 'IMPORT', description: 'Mercado', categoryId }]
    );
    expect(committed.session.revision).toBe(2);
    expect(committed.commitResult.summary).toMatchObject({ createdCount: 1, failedCount: 0 });
    expect(committed.progress).toMatchObject({ importedCount: 1, pendingCount: 0 });

    const closedInvoice = await prisma.creditCardInvoice.findUnique({
      where: {
        unique_credit_card_invoice_reference: {
          accountId,
          referenceYear: 2026,
          referenceMonth: 8
        }
      }
    });
    expect(closedInvoice).toMatchObject({ status: 'CLOSED', settlementType: null });
    const importedTransaction = await prisma.financialTransaction.findFirstOrThrow({
      where: { companyId, fromAccountId: accountId }
    });
    expect(importedTransaction.isExternalCreditCardSettlement).toBe(false);

    await expect(CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      1,
      [{ itemId, action: 'IMPORT', description: 'Mercado', categoryId }]
    )).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

    const resumed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(resumed.session?.revision).toBe(2);
    expect(resumed.preview?.items[0].progress.resolution).toBe('IMPORTED');

    const completed = await CreditCardReconciliationSessionService.updateStatus(
      context,
      started.session.id,
      2,
      'COMPLETED'
    );
    expect(completed.session).toMatchObject({ status: 'COMPLETED', revision: 3 });
    await expect(CreditCardReconciliationSessionService.reset(
      context,
      started.session.id,
      3
    )).rejects.toMatchObject({ code: 'SESSION_COMPLETED' });

    const reopened = await CreditCardReconciliationSessionService.updateStatus(
      context,
      started.session.id,
      3,
      'OPEN'
    );
    const transactionCount = await prisma.financialTransaction.count({ where: { companyId } });
    const reset = await CreditCardReconciliationSessionService.reset(
      context,
      started.session.id,
      reopened.session.revision
    );
    expect(reset).toEqual({ reset: true, referenceYear: 2026, referenceMonth: 8 });
    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(transactionCount);
    expect((await CreditCardReconciliationSessionService.get(context, 2026, 8)).session).toBeNull();
  });

  it('imports an eligible statement credit as a durable invoice credit', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Cashback recebido', '-10,00']]),
      fileName: 'credit.csv'
    });
    const item = started.preview.items[0];

    expect(item).toMatchObject({
      direction: 'CREDIT',
      canImport: false,
      canImportAsCredit: true
    });

    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      1,
      [{
        itemId: item.id,
        action: 'IMPORT_CREDIT',
        description: 'Cashback do cartão',
        creditKind: 'CASHBACK'
      }]
    );

    expect(committed.commitResult.summary).toMatchObject({ createdCount: 1, failedCount: 0 });
    expect(committed.progress).toMatchObject({ importedCount: 1, pendingCount: 0 });
    expect(committed.preview.items[0].progress).toMatchObject({
      resolution: 'IMPORTED',
      resolutionData: expect.objectContaining({
        action: 'IMPORT_CREDIT',
        creditKind: 'CASHBACK'
      })
    });
    expect(committed.preview.valueComparison).toMatchObject({
      status: 'MATCHED',
      file: {
        comparableAmount: '-10',
        comparableItemCount: 1
      },
      zenit: {
        totalAmount: '-10',
        itemCount: 1
      },
      differenceAmount: '0'
    });

    const credit = await prisma.financialTransaction.findFirstOrThrow({
      where: {
        companyId,
        toAccountId: accountId,
        creditCardCreditKind: 'CASHBACK'
      },
      include: { creditCardInvoice: true }
    });
    expect(credit).toMatchObject({
      type: 'INCOME',
      status: 'COMPLETED',
      amount: expect.anything()
    });
    expect(credit.amount.toString()).toBe('10');
    expect(credit.creditCardInvoice).toMatchObject({
      referenceYear: 2026,
      referenceMonth: 8,
      totalAmount: expect.anything()
    });
    expect(credit.creditCardInvoice?.totalAmount.toString()).toBe('-10');
    const evidence = await prisma.creditCardDescriptionHistory.findUniqueOrThrow({ where: { transactionId: credit.id } });
    expect(evidence).toMatchObject({ accountId, sourceDescription: 'Cashback recebido' });
    const anotherCredit = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV', targetReferenceYear: 2026, targetReferenceMonth: 9, fileName: 'setembro.csv',
      fileBase64: nubankFile([['2026-09-06', 'Cashback recebido', '-15,00']])
    });
    expect(anotherCredit.preview.items[0]).toMatchObject({
      suggestedDescription: 'Cashback do cartão', canImportAsCredit: true
    });
  });

  it('resumes a v1 snapshot after parser evolution without losing its decisions', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([
        ['2026-08-04', 'Mercado', '45,90'],
        ['2026-08-05', 'Cashback recebido', '-10,00']
      ]),
      fileName: 'legacy-v1.csv'
    });
    const ignored = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      started.preview.items[0].id,
      { expectedRevision: 1, decision: 'IGNORE' }
    );
    expect(ignored.session.revision).toBe(2);

    const persistedItems = await prisma.creditCardReconciliationItem.findMany({
      where: { sessionId: started.session.id },
      orderBy: { position: 'asc' }
    });
    const legacySnapshots = persistedItems.map((item) => {
      const snapshot = { ...(item.snapshot as any) };
      delete snapshot.canImportAsCredit;
      if (snapshot.direction === 'CREDIT') {
        snapshot.nonImportableReason = 'Credito ou ajuste nao suportado pela conciliacao v1';
      }
      return snapshot;
    });
    const legacyIdentityKeys = buildV1IdentityKeys(legacySnapshots, {
      includeCanImportAsCredit: false
    });

    await prisma.$transaction([
      prisma.creditCardReconciliationSession.update({
        where: { id: started.session.id },
        data: { parserVersion: 1 }
      }),
      ...persistedItems.map((item, index) =>
        prisma.creditCardReconciliationItem.update({
          where: { id: item.id },
          data: {
            snapshot: legacySnapshots[index],
            identityKey: legacyIdentityKeys[index]
          }
        })
      )
    ]);

    const resumed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(resumed.session).toMatchObject({ id: started.session.id, revision: 2, parserVersion: 1 });
    expect(resumed.progress).toMatchObject({ ignoredCount: 1, pendingCount: 1 });
    expect(resumed.preview?.items[0].progress.resolution).toBe('IGNORED');
    expect(resumed.preview?.items[1]).toMatchObject({
      canImportAsCredit: true,
      nonImportableReason: 'Credito ainda nao lancado'
    });

    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      2,
      [{
        itemId: started.preview.items[1].id,
        action: 'IMPORT_CREDIT',
        description: 'Cashback recebido',
        creditKind: 'CASHBACK'
      }]
    );
    expect(committed.session.revision).toBe(3);
    expect(committed.progress).toMatchObject({ ignoredCount: 1, importedCount: 1, pendingCount: 0 });
  });

  it('resumes transitional v1 snapshots that already contain credit importability', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Cashback recebido', '-10,00']]),
      fileName: 'transitional-v1.csv'
    });
    const persistedItem = await prisma.creditCardReconciliationItem.findFirstOrThrow({
      where: { sessionId: started.session.id }
    });
    const snapshot = persistedItem.snapshot as any;
    const [transitionalIdentityKey] = buildV1IdentityKeys([snapshot], {
      includeCanImportAsCredit: true
    });

    await prisma.$transaction([
      prisma.creditCardReconciliationSession.update({
        where: { id: started.session.id },
        data: { parserVersion: 1 }
      }),
      prisma.creditCardReconciliationItem.update({
        where: { id: persistedItem.id },
        data: { identityKey: transitionalIdentityKey }
      })
    ]);

    const resumed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(resumed.session).toMatchObject({ id: started.session.id, revision: 1, parserVersion: 1 });
    expect(resumed.progress).toMatchObject({ pendingCount: 1 });
    expect(resumed.preview?.items[0].canImportAsCredit).toBe(true);
  });

  it('resets OPEN evidence after the card becomes inactive and the target becomes settled', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'reset-after-settlement.csv'
    });
    await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.PAID,
        settlementType: 'EXTERNAL',
        settledAt: new Date('2026-08-15T12:00:00.000Z'),
        totalAmount: 0
      }
    });
    await prisma.financialAccount.update({
      where: { id: accountId },
      data: { isActive: false }
    });

    const reset = await CreditCardReconciliationSessionService.reset(
      context,
      started.session.id,
      started.session.revision
    );
    expect(reset).toEqual({ reset: true, referenceYear: 2026, referenceMonth: 8 });
    expect(await prisma.creditCardReconciliationSession.findUnique({
      where: { id: started.session.id }
    })).toBeNull();
    expect(await prisma.creditCardInvoice.count({ where: { accountId } })).toBe(1);
  });

  it('rejects a snapshot identity mismatch before reserving or creating financial effects', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'snapshot.csv'
    });
    await prisma.creditCardReconciliationItem.update({
      where: {
        unique_credit_card_reconciliation_source_item: {
          sessionId: started.session.id,
          sourceItemId: started.preview.items[0].id
        }
      },
      data: { identityKey: '0'.repeat(64) }
    });

    await expect(CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      [{
        itemId: started.preview.items[0].id,
        description: 'Mercado',
        categoryId
      }]
    )).rejects.toMatchObject({ code: 'SESSION_SNAPSHOT_MISMATCH' });

    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
    const persisted = await prisma.creditCardReconciliationSession.findUniqueOrThrow({
      where: { id: started.session.id }
    });
    expect(persisted).toMatchObject({ revision: started.session.revision });
    expect(persisted.activeMutationToken).toBeNull();
  });

  it('does not reuse a duplicate override when an exact match appears after reservation', async () => {
    const fileBase64 = nubankFile([['2026-08-04', 'Surgiu durante commit', '10,00']]);
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'match-after-reservation.csv'
    });
    const pendingPreview = await CreditCardStatementReconciliationService.buildPreview({
      accountId,
      companyId,
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'match-after-reservation.csv'
    });
    expect(pendingPreview.items[0]).toMatchObject({ status: 'PENDING', matchedTransactions: [] });

    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const exact = await prisma.financialTransaction.create({
      data: {
        description: 'Surgiu durante commit',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const exactPreview = await CreditCardStatementReconciliationService.buildPreview({
      accountId,
      companyId,
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'match-after-reservation.csv'
    });
    expect(exactPreview.items[0]).toMatchObject({ status: 'OK', reason: 'EXACT' });

    const previewSpy = jest.spyOn(
      CreditCardStatementReconciliationService,
      'buildPreview'
    );
    previewSpy
      .mockResolvedValueOnce(pendingPreview)
      .mockResolvedValueOnce(exactPreview);

    try {
      const committed = await CreditCardReconciliationSessionService.commit(
        context,
        started.session.id,
        started.session.revision,
        [{
          itemId: started.preview.items[0].id,
          action: 'IMPORT',
          description: 'Surgiu durante commit',
          categoryId
        }]
      );

      expect(committed.commitResult.results[0]).toMatchObject({ status: 'SKIPPED_DUPLICATE' });
      expect(committed.progress).toMatchObject({ importedCount: 0, pendingCount: 1 });
      expect(committed.preview.items[0]).toMatchObject({
        status: 'SIMILAR',
        operationalMatchState: 'UNCONFIRMED',
        progress: { resolution: 'PENDING' }
      });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(1);
      expect(await prisma.financialTransaction.findUnique({ where: { id: exact.id } })).not.toBeNull();
    } finally {
      previewSpy.mockRestore();
    }
  });

  it('auto-confirms only a unique real target-invoice transaction, claims it once, and restores ignored items', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 30
      }
    });
    const existing = await prisma.financialTransaction.create({
      data: {
        description: 'Existente',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([
        ['2026-08-04', 'Existente', '10,00'],
        ['2026-08-05', 'Outro', '20,00']
      ]),
      fileName: 'two.csv'
    });
    const [first, second] = started.preview.items;
    expect(started.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 1 });
    expect(first.progress).toMatchObject({
      resolution: 'CONFIRMED_EXISTING',
      transactionIds: [existing.id],
      resolutionData: {
        mode: 'AUTO_EXACT',
        transactionId: existing.id,
        transactionIds: [existing.id]
      }
    });
    expect(started.events.some((event: any) => event.action === 'AUTO_CONFIRM_EXISTING')).toBe(true);

    await expect(CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      second.id,
      { expectedRevision: 1, decision: 'CONFIRM_EXISTING', transactionIds: [existing.id] }
    )).rejects.toMatchObject({ code: 'TRANSACTION_ALREADY_CLAIMED' });

    const ignored = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      second.id,
      { expectedRevision: 1, decision: 'IGNORE' }
    );
    expect(ignored.progress).toMatchObject({ confirmedExistingCount: 1, ignoredCount: 1, pendingCount: 0 });
    const restored = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      second.id,
      { expectedRevision: 2, decision: 'RESTORE' }
    );
    expect(restored.progress).toMatchObject({ ignoredCount: 0, pendingCount: 1 });
  });

  it('unconfirms an automatic existing match without changing finance and keeps the same match suppressed', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const existing = await prisma.financialTransaction.create({
      data: {
        description: 'Existente',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const fileBase64 = nubankFile([['2026-08-04', 'Existente', '10,00']]);
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'unconfirm.csv'
    });
    expect(started.preview.items[0].progress.resolution).toBe('CONFIRMED_EXISTING');
    const financialBefore = await prisma.financialTransaction.findUniqueOrThrow({
      where: { id: existing.id }
    });

    const unconfirmed = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      started.preview.items[0].id,
      { expectedRevision: started.session.revision, decision: 'UNCONFIRM_EXISTING' }
    );

    expect(unconfirmed.session.revision).toBe(2);
    expect(unconfirmed.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
    expect(unconfirmed.preview.items[0]).toMatchObject({
      status: 'PENDING',
      operationalMatchState: 'SUPPRESSED',
      progress: {
        resolution: 'PENDING',
        transactionIds: [],
        resolutionData: {
          mode: 'AUTO_MATCH_SUPPRESSED',
          suppressedResolution: 'CONFIRMED_EXISTING',
          matchKey: `transaction:${existing.id}`,
          transactionId: existing.id,
          transactionIds: [existing.id]
        }
      }
    });
    expect(unconfirmed.preview.items[0].matchedTransactions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: existing.id })])
    );
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: existing.id }
    })).toBe(0);
    expect(await prisma.financialTransaction.findUniqueOrThrow({ where: { id: existing.id } }))
      .toEqual(financialBefore);
    expect(unconfirmed.events.some((event: any) => event.action === 'UNCONFIRM_EXISTING')).toBe(true);

    const reloaded = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'unconfirm.csv'
    });
    expect(reloaded.preview.items[0]).toMatchObject({
      status: 'PENDING',
      operationalMatchState: 'SUPPRESSED',
      progress: {
        resolution: 'PENDING',
        resolutionData: { mode: 'AUTO_MATCH_SUPPRESSED' }
      }
    });

    const imported = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      reloaded.session.revision,
      [{
        itemId: reloaded.preview.items[0].id,
        action: 'IMPORT',
        description: 'Existente revisado',
        categoryId
      }]
    );
    expect(imported.commitResult.results[0]).toMatchObject({ status: 'CREATED' });
    expect(imported.progress).toMatchObject({ importedCount: 1, pendingCount: 0 });
    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(2);
    expect(await prisma.financialTransaction.findUniqueOrThrow({ where: { id: existing.id } }))
      .toEqual(financialBefore);
  });

  it('keeps a claimed exact match pending for review without failing session start', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const existing = await prisma.financialTransaction.create({
      data: {
        description: 'Ja reivindicado',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const priorSession = await prisma.creditCardReconciliationSession.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 7,
        sourceType: 'NUBANK_CSV',
        fileHash: 'a'.repeat(64),
        fileName: 'prior.csv',
        fileData: Buffer.from('prior'),
        statementSnapshot: {},
        createdBy: userId,
        updatedBy: userId
      }
    });
    const priorItem = await prisma.creditCardReconciliationItem.create({
      data: {
        sessionId: priorSession.id,
        sourceItemId: 'prior-item',
        identityKey: 'b'.repeat(64),
        position: 1,
        snapshot: {},
        resolution: 'CONFIRMED_EXISTING',
        resolutionData: { transactionIds: [existing.id] },
        resolvedAt: new Date(),
        resolvedBy: userId
      }
    });
    await prisma.creditCardReconciliationItemTransaction.create({
      data: {
        itemId: priorItem.id,
        transactionId: existing.id,
        transactionSnapshot: { id: existing.id }
      }
    });

    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-04', 'Ja reivindicado', '10,00']]),
      fileName: 'claimed.csv'
    });

    expect(started.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
    expect(started.preview.items[0]).toMatchObject({
      status: 'SIMILAR',
      reason: 'EXACT',
      operationalMatchState: 'CLAIMED',
      progress: { resolution: 'PENDING', transactionIds: [] }
    });
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: existing.id }
    })).toBe(1);
  });

  it('does not auto-confirm when two statement items point to the same exact match', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 20
      }
    });
    const existing = await prisma.financialTransaction.create({
      data: {
        description: 'Duplicado no arquivo',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });

    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([
        ['2026-08-04', 'Duplicado no arquivo', '10,00'],
        ['2026-08-04', 'Duplicado no arquivo', '10,00']
      ]),
      fileName: 'duplicated-match.csv'
    });

    expect(started.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 2 });
    expect(started.preview.items).toHaveLength(2);
    expect(started.preview.items.every((item) =>
      item.status === 'SIMILAR' &&
      item.reason === 'AMBIGUOUS_EXACT' &&
      item.operationalMatchState === 'REVERSE_AMBIGUOUS'
    )).toBe(true);
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: existing.id }
    })).toBe(0);

    const [confirmedItem, importedItem] = started.preview.items;
    const confirmed = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      confirmedItem.id,
      { expectedRevision: started.session.revision, decision: 'CONFIRM_EXISTING', transactionIds: [existing.id] }
    );
    expect(confirmed.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 1 });

    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      confirmed.session.revision,
      [{
        itemId: importedItem.id,
        action: 'IMPORT',
        description: 'Duplicado revisado',
        categoryId
      }]
    );
    expect(committed.commitResult.results[0]).toMatchObject({ status: 'CREATED' });
    expect(committed.progress).toMatchObject({
      confirmedExistingCount: 1,
      importedCount: 1,
      pendingCount: 0
    });
    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(2);
  });

  it('invalidates an automatic exact confirmation when a second exact candidate makes it ambiguous', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const firstMatch = await prisma.financialTransaction.create({
      data: {
        description: 'Candidato exato',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-04', 'Candidato exato', '10,00']]),
      fileName: 'exact-becomes-ambiguous.csv'
    });
    expect(started.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });

    await prisma.financialTransaction.create({
      data: {
        description: 'Outro candidato exato',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });

    const refreshed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(refreshed.session).toMatchObject({ id: started.session.id, revision: 2, status: 'OPEN' });
    expect(refreshed.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
    expect(refreshed.preview!.items[0]).toMatchObject({
      status: 'SIMILAR',
      reason: 'AMBIGUOUS_EXACT',
      progress: { resolution: 'PENDING', transactionIds: [] }
    });
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: firstMatch.id }
    })).toBe(0);
    expect(refreshed.events.some((event: any) => event.action === 'INVALIDATE')).toBe(true);
  });

  it('rebuilds automatic-match invalidation evidence under the workspace lock', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const exact = await prisma.financialTransaction.create({
      data: {
        description: 'Evidencia sob lock',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const fileBase64 = nubankFile([['2026-08-04', 'Evidencia sob lock', '10,00']]);
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'locked-invalidation.csv'
    });
    expect(started.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });
    const exactPreview = await CreditCardStatementReconciliationService.buildPreview({
      accountId,
      companyId,
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'locked-invalidation.csv'
    });
    const currentMatch = exactPreview.items[0].matchedTransactions[0];
    const ambiguousPreview = {
      ...exactPreview,
      items: [{
        ...exactPreview.items[0],
        status: 'SIMILAR',
        reason: 'AMBIGUOUS_EXACT',
        matchedTransactions: [
          currentMatch,
          {
            ...currentMatch,
            id: exact.id + 1_000_000,
            matchKey: `transaction:${exact.id + 1_000_000}`
          }
        ]
      }]
    } as any;
    let previewCall = 0;
    let transactionLockRejected = false;
    const previewSpy = jest.spyOn(
      CreditCardStatementReconciliationService,
      'buildPreview'
    ).mockImplementation(async () => {
      previewCall += 1;
      if (previewCall === 2) {
        try {
          await prisma.$transaction((otherTx) => otherTx.$queryRaw`
            SELECT id
            FROM "FinancialTransaction"
            WHERE id = ${exact.id}
            FOR UPDATE NOWAIT
          `);
        } catch (error) {
          if (!isPostgresNowaitLockError(error)) {
            throw error;
          }
          transactionLockRejected = true;
        }
      }
      return previewCall === 1 ? exactPreview : ambiguousPreview;
    });

    try {
      const refreshed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
      expect(refreshed.session).toMatchObject({ revision: 2, status: 'OPEN' });
      expect(refreshed.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
      expect(refreshed.preview!.items[0]).toMatchObject({
        status: 'SIMILAR',
        reason: 'AMBIGUOUS_EXACT',
        progress: { resolution: 'PENDING', transactionIds: [] }
      });
      expect(transactionLockRejected).toBe(true);
      expect(previewSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(previewSpy.mock.calls.every(([params]) => Boolean(params.existingTx))).toBe(true);
    } finally {
      previewSpy.mockRestore();
    }
  });

  it('does not invalidate reconciliation evidence while a commit token is active', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const exact = await prisma.financialTransaction.create({
      data: {
        description: 'Commit em andamento',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-04', 'Commit em andamento', '10,00']]),
      fileName: 'active-mutation.csv'
    });
    expect(started.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });
    await prisma.financialTransaction.update({
      where: { id: exact.id },
      data: { amount: 11 }
    });
    await prisma.creditCardReconciliationSession.update({
      where: { id: started.session.id },
      data: {
        activeMutationToken: '00000000-0000-4000-8000-000000000001',
        activeMutationAt: new Date()
      }
    });

    const refreshed = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(refreshed.session!.revision).toBe(started.session.revision);
    expect(refreshed.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: exact.id }
    })).toBe(1);
    expect(refreshed.events.some((event: any) => event.action === 'INVALIDATE')).toBe(false);
  });

  it('keeps a human confirmation through classifier ambiguity but invalidates stale linked evidence', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const selected = await prisma.financialTransaction.create({
      data: {
        description: 'Escolhido manualmente',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-04', 'Confirmacao humana', '10,00']]),
      fileName: 'human-confirmation.csv'
    });
    expect(started.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });
    const unconfirmed = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      started.preview.items[0].id,
      { expectedRevision: started.session.revision, decision: 'UNCONFIRM_EXISTING' }
    );
    const confirmed = await CreditCardReconciliationSessionService.decide(
      context,
      started.session.id,
      started.preview.items[0].id,
      {
        expectedRevision: unconfirmed.session.revision,
        decision: 'CONFIRM_EXISTING',
        transactionIds: [selected.id]
      }
    );
    expect(confirmed.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });

    await prisma.financialTransaction.create({
      data: {
        description: 'Concorrente exato',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const ambiguous = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(ambiguous.session!.revision).toBe(confirmed.session.revision);
    expect(ambiguous.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });
    expect(ambiguous.preview!.items[0]).toMatchObject({
      status: 'SIMILAR',
      reason: 'AMBIGUOUS_EXACT',
      progress: { resolution: 'CONFIRMED_EXISTING', transactionIds: [selected.id] }
    });

    await prisma.financialTransaction.update({
      where: { id: selected.id },
      data: { amount: 11 }
    });
    const invalidated = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(invalidated.session!.revision).toBe(confirmed.session.revision + 1);
    expect(invalidated.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
    expect(invalidated.preview!.items[0].progress).toMatchObject({
      resolution: 'PENDING',
      transactionIds: []
    });
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: selected.id }
    })).toBe(0);
  });

  it('demotes an exact transaction without the target invoice instead of auto-confirming it', async () => {
    const existing = await prisma.financialTransaction.create({
      data: {
        description: 'Sem fatura',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        categoryId,
        companyId,
        createdBy: userId
      }
    });

    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-04', 'Sem fatura', '10,00']]),
      fileName: 'missing-invoice.csv'
    });

    expect(started.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
    expect(started.preview.items[0]).toMatchObject({
      status: 'SIMILAR',
      reason: 'EXACT',
      operationalMatchState: 'OUT_OF_SCOPE',
      progress: { resolution: 'PENDING', transactionIds: [] }
    });
    expect(started.preview.items[0].matchedTransactions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: existing.id, invoiceReference: null })])
    );
    expect(await prisma.creditCardReconciliationItemTransaction.count({
      where: { transactionId: existing.id }
    })).toBe(0);
  });

  it('does not claim an exact preview whose financial identity changed before persistence', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.OPEN,
        totalAmount: 10
      }
    });
    const existing = await prisma.financialTransaction.create({
      data: {
        description: 'Mudou durante o start',
        amount: 10,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const fileBase64 = nubankFile([['2026-08-04', 'Mudou durante o start', '10,00']]);
    const stalePreview = await CreditCardStatementReconciliationService.buildPreview({
      accountId,
      companyId,
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64,
      fileName: 'stale-match.csv'
    });
    expect(stalePreview.items[0].status).toBe('OK');
    await prisma.financialTransaction.update({
      where: { id: existing.id },
      data: { amount: 11 }
    });
    const previewSpy = jest.spyOn(
      CreditCardStatementReconciliationService,
      'buildPreview'
    ).mockResolvedValue(stalePreview);

    try {
      const started = await CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_CSV',
        targetReferenceYear: 2026,
        targetReferenceMonth: 8,
        fileBase64,
        fileName: 'stale-match.csv'
      });
      expect(started.progress).toMatchObject({ confirmedExistingCount: 0, pendingCount: 1 });
      expect(started.preview.items[0]).toMatchObject({
        status: 'SIMILAR',
        reason: 'EXACT',
        operationalMatchState: 'IDENTITY_CHANGED',
        progress: { resolution: 'PENDING', transactionIds: [] }
      });
      expect(await prisma.creditCardReconciliationItemTransaction.count({
        where: { transactionId: existing.id }
      })).toBe(0);
    } finally {
      previewSpy.mockRestore();
    }
  });

  it('reopens a completed session when a linked financial transaction is materially changed', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'invoice.csv'
    });
    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      1,
      [{ itemId: started.preview.items[0].id, description: 'Mercado', categoryId }]
    );
    const completed = await CreditCardReconciliationSessionService.updateStatus(
      context,
      started.session.id,
      committed.session.revision,
      'COMPLETED'
    );
    const transactionId = completed.preview.items[0].progress.transactionIds[0];
    await prisma.financialTransaction.update({
      where: { id: transactionId },
      data: { amount: 46 }
    });

    const invalidated = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(invalidated.session).toMatchObject({ status: 'OPEN', revision: 4 });
    expect(invalidated.preview?.items[0].progress.resolution).toBe('PENDING');
    expect(invalidated.events.some((event) => event.action === 'INVALIDATE')).toBe(true);
  });

  it('rejects paid targets and scopes every lookup to the authenticated company and card', async () => {
    await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.PAID,
        totalAmount: 0
      }
    });
    await expect(CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'paid.csv'
    })).rejects.toMatchObject({ code: 'SESSION_TARGET_PAID' });

    await expect(CreditCardReconciliationSessionService.get(
      { ...context, companyId: companyId + 999999 },
      2026,
      8
    )).rejects.toBeInstanceOf(CreditCardReconciliationSessionError);
  });

  it('rejects every persisted settlement signal even when invoice status says CLOSED', async () => {
    await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.CLOSED,
        settlementType: 'EXTERNAL',
        settledAt: new Date('2026-08-15T12:00:00.000Z'),
        totalAmount: 0
      }
    });

    await expect(CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'settled-status-mismatch.csv'
    })).rejects.toMatchObject({ code: 'SESSION_TARGET_PAID' });
  });

  it('rejects a completed payment link even when status and settlement type are inconsistent', async () => {
    const payer = await prisma.financialAccount.create({
      data: {
        name: 'Conta pagadora inconsistente',
        type: 'CHECKING',
        balance: 1000,
        companyId
      }
    });
    const payment = await prisma.financialTransaction.create({
      data: {
        description: 'Pagamento persistido',
        amount: 50,
        date: new Date('2026-08-15T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-15T12:00:00.000Z'),
        type: TransactionType.TRANSFER,
        status: TransactionStatus.COMPLETED,
        fromAccountId: payer.id,
        toAccountId: accountId,
        companyId,
        createdBy: userId
      }
    });
    await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.CLOSED,
        settlementType: null,
        paymentTransactionId: payment.id,
        totalAmount: 50
      }
    });

    await expect(CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'paid-link-status-mismatch.csv'
    })).rejects.toMatchObject({ code: 'SESSION_TARGET_PAID' });
  });

  it.each(['projected', 'materialized', 'legacy', 'materialized after preview'] as const)(
    'confirms the statement amount exactly once for a %s Dropbox occurrence',
    async (initialState) => {
      const closingDate = new Date('2026-12-10T12:00:00Z');
      const template = await prisma.recurringTransaction.create({ data: {
        description: 'Dropbox', amount: 69, type: 'EXPENSE', frequency: 'MONTHLY',
        startDate: new Date('2026-01-01T12:00:00Z'), nextDueDate: closingDate,
        fromAccountId: accountId, categoryId, companyId, createdBy: userId
      } });
      const occurrenceKey = `${template.id}:2026-12`;
      const runClosing = () => FixedTransactionService.materializeOccurrence({
        companyId, userId, templateId: template.id, occurrenceDate: closingDate
      });
      const where = { companyId, recurringTransactionId: template.id };
      try {
        let originalId: number | undefined;
        if (initialState === 'materialized' || initialState === 'legacy') {
          originalId = (await runClosing()).transaction.id;
          if (initialState === 'legacy') {
            await prisma.financialTransaction.update({ where: { id: originalId }, data: { occurrenceKey: null } });
          }
        }
        const started = await CreditCardReconciliationSessionService.start(context, {
          sourceType: 'NUBANK_CSV', targetReferenceYear: 2026, targetReferenceMonth: 12,
          fileName: 'dezembro.csv', fileBase64: nubankFile([['2026-11-10', 'Dropbox Fhs9llrvt8yy', '68,76']])
        });
        const selection = {
          itemId: started.preview.items[0].id, action: 'LINK_FIXED' as const, applyStatementAmount: true as const,
          fixedTemplateId: template.id, occurrenceKey, fixedTransactionId: originalId
        };
        if (initialState === 'materialized after preview') originalId = (await runClosing()).transaction.id;
        const beforeConfirm = await prisma.financialTransaction.findMany({ where });
        expect(beforeConfirm.map(row => row.amount.toString())).toEqual(originalId ? ['69'] : []);

        const saved = await CreditCardReconciliationSessionService.commit(context, started.session.id,
          started.session.revision, [selection]);
        expect(saved.commitResult.results[0].status).toBe('LINKED_FIXED');
        const [expense] = await prisma.financialTransaction.findMany({ where });
        expect(expense).toMatchObject({ fromAccountId: accountId, categoryId, description: 'Dropbox' });
        expect(saved.commitResult.results[0].createdTransactionIds).toEqual(originalId ? [] : [expense.id]);
        expect(saved.commitResult.summary).toMatchObject({ createdCount: originalId ? 0 : 1, linkedFixedCount: 1 });
        if (originalId) expect(expense.id).toBe(originalId);
        expect(expense.amount.toString()).toBe('68.76');
        const again = await runClosing();
        expect(again).toMatchObject({ created: false, transaction: { id: expense.id } });
        expect(await prisma.financialTransaction.count({ where })).toBe(1);
        const detail = await CreditCardInvoiceService.getInvoiceById(expense.creditCardInvoiceId!, companyId);
        expect(detail).toMatchObject({ referenceYear: 2026, referenceMonth: 12, totalAmount: '68.76', fixedItemCount: 0 });
        expect(detail!.transactions.map(row => row.id)).toEqual([expense.id]);
        expect((await prisma.financialAccount.findUniqueOrThrow({ where: { id: accountId } })).balance.toString()).toBe('-68.76');
        expect((await prisma.recurringTransaction.findUniqueOrThrow({ where: { id: template.id } })).amount.toString()).toBe('69');
        const january = await CreditCardInvoiceService.getReconciliationProjectedFixed({
          accountId, companyId, referenceYear: 2027, referenceMonth: 1
        });
        expect(january).toEqual([expect.objectContaining({ fixedTemplateId: template.id, amount: '69' })]);
        const reopened = await CreditCardReconciliationSessionService.get(context, 2026, 12);
        expect(reopened.preview!.items[0].progress).toMatchObject({
          resolution: 'LINKED_FIXED', resolutionData: { mode: 'MATERIALIZED_FIXED', fixedTemplateId: template.id, occurrenceKey }
        });
        const claim = await prisma.creditCardReconciliationItemTransaction.findMany({ where: { transactionId: expense.id } });
        expect(claim).toHaveLength(1);

        const unlinked = await CreditCardReconciliationSessionService.decide(context, started.session.id, selection.itemId,
          { expectedRevision: reopened.session!.revision, decision: 'UNLINK_FIXED' });
        expect(unlinked.preview.items[0].progress.resolution).toBe('PENDING');
        expect((await prisma.financialTransaction.findUniqueOrThrow({ where: { id: expense.id } })).amount.toString()).toBe('68.76');
        const reapplied = await CreditCardReconciliationSessionService.commit(context, started.session.id, unlinked.session.revision,
          [{ ...selection, fixedTransactionId: expense.id }]);
        expect(reapplied.commitResult.results[0].status).toBe('LINKED_FIXED');
        expect(await prisma.financialTransaction.count({ where })).toBe(1);
        expect((await prisma.financialAccount.findUniqueOrThrow({ where: { id: accountId } })).balance.toString()).toBe('-68.76');
      } finally {
        await prisma.financialTransaction.deleteMany({ where });
        await prisma.recurringTransaction.delete({ where: { id: template.id } });
      }
    }
  );

  it('applies the real amount to a previously confirmed projection only after explicit confirmation', async () => {
    const template = await prisma.recurringTransaction.create({ data: {
      description: 'Dropbox', amount: 69, type: 'EXPENSE', frequency: 'MONTHLY',
      startDate: new Date('2026-01-01T12:00:00Z'), nextDueDate: new Date('2026-12-10T12:00:00Z'),
      fromAccountId: accountId, categoryId, companyId, createdBy: userId
    } });
    const where = { companyId, recurringTransactionId: template.id };
    try {
      const source = {
        sourceType: 'NUBANK_CSV' as const, targetReferenceYear: 2026, targetReferenceMonth: 12,
        fileName: 'dezembro.csv', fileBase64: nubankFile([
          ['2026-11-10', 'Dropbox Fhs9llrvt8yy', '68,76'], ['2026-11-09', 'Outra cobrança', '51,00']
        ])
      };
      const started = await CreditCardReconciliationSessionService.start(context, source);
      const charge = started.preview.items.find(row => row.sourceDescription === 'Dropbox Fhs9llrvt8yy')!;
      const other = started.preview.items.find(row => row.sourceDescription === 'Outra cobrança')!;
      const choice = { itemId: charge.id, action: 'LINK_FIXED' as const,
        fixedTemplateId: template.id, occurrenceKey: `${template.id}:2026-12` };
      const legacy = await CreditCardReconciliationSessionService.commit(context, started.session.id, started.session.revision, [choice]);
      expect(legacy.commitResult.results[0].status).toBe('LINKED_FIXED');
      const reopened = await CreditCardReconciliationSessionService.get(context, 2026, 12);
      expect(await prisma.financialTransaction.count({ where })).toBe(0);
      const applied = await CreditCardReconciliationSessionService.commit(context, started.session.id, reopened.session!.revision,
        [{ ...choice, applyStatementAmount: true }]);
      expect(applied.preview.items.find(row => row.id === charge.id)!.progress).toMatchObject({
        resolution: 'LINKED_FIXED', resolutionData: { mode: 'MATERIALIZED_FIXED' }
      });
      const expenses = await prisma.financialTransaction.findMany({ where });
      expect(expenses.map(row => row.amount.toString())).toEqual(['68.76']);
      const sameExpense = { ...choice, fixedTransactionId: expenses[0].id, applyStatementAmount: true as const };
      const duplicate = await CreditCardReconciliationSessionService.commit(context, started.session.id, applied.session.revision,
        [{ ...sameExpense, itemId: other.id }]);
      expect(duplicate.commitResult.results[0].status).toBe('FAILED');
      expect((await prisma.financialTransaction.findUniqueOrThrow({ where: { id: expenses[0].id } })).amount.toString()).toBe('68.76');
      await CreditCardReconciliationSessionService.reset(context, started.session.id, duplicate.session.revision);
      const restarted = await CreditCardReconciliationSessionService.start(context, source);
      const sameCharge = restarted.preview.items.find(row => row.sourceDescription === charge.sourceDescription)!;
      expect(sameCharge.matchedTransactions.map(row => row.id)).toContain(expenses[0].id);
      if (sameCharge.progress.resolution === 'PENDING') {
        const result = await CreditCardReconciliationSessionService.commit(context, restarted.session.id,
          restarted.session.revision, [{ ...sameExpense, itemId: sameCharge.id }]);
        expect(result.commitResult.results[0].status).toBe('LINKED_FIXED');
      }
      expect(await prisma.financialTransaction.count({ where })).toBe(1);
    } finally {
      await prisma.financialTransaction.deleteMany({ where });
      await prisma.recurringTransaction.delete({ where: { id: template.id } });
    }
  });

  it('links a manually selected projected Dropbox charge, preserving its amount and suggesting it next month', async () => {
    const description = 'Dropbox Fhs9llrvt8yy';
    const template = await prisma.recurringTransaction.create({
      data: {
        description: 'Dropbox', amount: 69, type: 'EXPENSE', frequency: 'MONTHLY', dayOfMonth: 10,
        startDate: new Date('2026-01-01T12:00:00Z'), nextDueDate: new Date('2026-12-10T12:00:00Z'),
        fromAccountId: accountId, categoryId, companyId, createdBy: userId
      }
    });
    const occurrenceKey = `${template.id}:2026-12`;
    const selection = { action: 'LINK_FIXED' as const, fixedTemplateId: template.id, occurrenceKey };
    try {
      const started = await CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_CSV', targetReferenceYear: 2026, targetReferenceMonth: 12,
        fileName: 'dezembro.csv', fileBase64: nubankFile([
          ['2026-11-10', description, '68,76'], ['2026-11-11', 'Outra assinatura', '70,43']
        ])
      });
      const charge = started.preview.items.find(item => item.sourceDescription === description)!;
      const other = started.preview.items.find(item => item.sourceDescription === 'Outra assinatura')!;
      expect(charge).toMatchObject({ status: 'PENDING', matchedTransactions: [] });
      const wrongMonth = await CreditCardReconciliationSessionService.commit(context, started.session.id,
        started.session.revision, [{ itemId: charge.id, ...selection, occurrenceKey: `${template.id}:2026-11` }]);
      expect(wrongMonth.commitResult.results[0]).toMatchObject({ status: 'FAILED', createdTransactionIds: [] });
      expect(await prisma.creditCardRecurringDescriptionAlias.count({ where: { fixedTemplateId: template.id } })).toBe(0);
      const committed = await CreditCardReconciliationSessionService.commit(context, started.session.id,
        wrongMonth.session.revision, [{ itemId: charge.id, ...selection }]);
      expect(committed.commitResult.results[0]).toMatchObject({ status: 'LINKED_FIXED', createdTransactionIds: [] });
      const reopened = await CreditCardReconciliationSessionService.get(context, 2026, 12);
      expect(reopened.preview!.items.find(item => item.id === charge.id)).toMatchObject({
        amount: '68.76', progress: { resolution: 'LINKED_FIXED', resolutionData: { fixedTemplateId: template.id, occurrenceKey } }
      });
      expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
      expect((await prisma.recurringTransaction.findUniqueOrThrow({ where: { id: template.id } })).amount.toString()).toBe('69');
      expect(await prisma.creditCardRecurringDescriptionAlias.findMany({ where: { fixedTemplateId: template.id } }))
        .toEqual([expect.objectContaining({ accountId, sourceDescription: description })]);

      const duplicate = await CreditCardReconciliationSessionService.commit(context, started.session.id,
        reopened.session!.revision, [{ itemId: other.id, ...selection }]);
      expect(duplicate.commitResult.results[0]).toMatchObject({ status: 'FAILED', createdTransactionIds: [] });
      expect(duplicate.preview.items.find(item => item.id === other.id)?.progress.resolution).toBe('PENDING');
      expect(await prisma.creditCardRecurringDescriptionAlias.count({ where: { fixedTemplateId: template.id } })).toBe(1);

      const january = await CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_OFX', targetReferenceYear: 2027, targetReferenceMonth: 1, fileName: 'janeiro.ofx',
        fileBase64: creditCardOfx([{ id: 'jan-1', date: '20261210', amount: '-72.15', description }]).toString('base64')
      });
      expect(january.preview.items[0]).toMatchObject({
        status: 'SIMILAR', progress: { resolution: 'PENDING' },
        matchedTransactions: [expect.objectContaining({ matchSource: 'PROJECTED_FIXED', fixedTemplateId: template.id,
          occurrenceKey: `${template.id}:2027-01` })]
      });
      const januaryItemId = january.preview.items[0].id;
      const accepted = await CreditCardReconciliationSessionService.commit(context, january.session.id,
        january.session.revision, [{ itemId: januaryItemId, action: 'LINK_FIXED' }]);
      expect(accepted.commitResult.results[0]).toMatchObject({ status: 'LINKED_FIXED', createdTransactionIds: [] });
      const januaryReopened = await CreditCardReconciliationSessionService.get(context, 2027, 1);
      expect(januaryReopened.preview!.items[0].progress).toMatchObject({
        resolution: 'LINKED_FIXED', resolutionData: { fixedTemplateId: template.id, occurrenceKey: `${template.id}:2027-01` }
      });
      const unlinked = await CreditCardReconciliationSessionService.decide(context, started.session.id, charge.id, {
        expectedRevision: duplicate.session.revision, decision: 'UNLINK_FIXED'
      });
      const linkedOther = await CreditCardReconciliationSessionService.commit(context, started.session.id,
        unlinked.session.revision, [{ itemId: other.id, ...selection }]);
      expect(linkedOther.commitResult.results[0]).toMatchObject({ status: 'LINKED_FIXED', createdTransactionIds: [] });
      expect(linkedOther.preview.items.find(item => item.id === charge.id)?.progress.resolution).toBe('PENDING');
    } finally {
      await prisma.recurringTransaction.delete({ where: { id: template.id } });
    }
  });

  it('preserves a completed legacy manual fixed link with a cent difference until unlinked or the projection disappears', async () => {
    const template = await prisma.recurringTransaction.create({ data: {
      description: 'Armazenamento', amount: 69, type: 'EXPENSE', frequency: 'MONTHLY',
      startDate: new Date('2026-12-01T12:00:00Z'), nextDueDate: new Date('2027-01-10T12:00:00Z'),
      fromAccountId: accountId, categoryId, companyId, createdBy: userId
    } });
    try {
      const started = await CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_CSV', targetReferenceYear: 2027, targetReferenceMonth: 1, fileName: 'janeiro.csv',
        fileBase64: nubankFile([['2027-01-10', 'Dropbox AB12', '68,95']])
      });
      const charge = started.preview.items[0];
      const occurrenceKey = `${template.id}:2027-01`;
      expect(charge.matchedTransactions).toEqual([expect.objectContaining({ occurrenceKey })]);
      const { id: sessionId } = started.session;
      const oldClientSelection = [{ itemId: charge.id, action: 'LINK_FIXED' as const }];
      const linked = await CreditCardReconciliationSessionService.commit(context, sessionId, started.session.revision, oldClientSelection);
      const complete = await CreditCardReconciliationSessionService.updateStatus(context, sessionId, linked.session.revision, 'COMPLETED');
      // The pre-occurrence protocol stored exactly this human checkpoint, without a template/key.
      const legacyData = { action: 'LINK_FIXED', mode: null, transactionIds: [] };
      const restoreLegacyEncoding = () => prisma.creditCardReconciliationItem.updateMany({
        where: { sessionId, sourceItemId: charge.id }, data: { resolutionData: legacyData }
      });
      await restoreLegacyEncoding();
      const restored = await CreditCardReconciliationSessionService.get(context, 2027, 1);
      expect(restored.session).toMatchObject({ status: 'COMPLETED', revision: complete.session.revision });
      expect(restored.preview!.items[0]).toMatchObject({ status: 'SIMILAR', reason: 'AMOUNT_DIVERGENCE',
        progress: { resolution: 'LINKED_FIXED' }, matchedTransactions: [expect.objectContaining({ occurrenceKey })] });

      const open = await CreditCardReconciliationSessionService.updateStatus(context, sessionId, complete.session.revision, 'OPEN');
      const unlinked = await CreditCardReconciliationSessionService.decide(context, sessionId, charge.id,
        { expectedRevision: open.session.revision, decision: 'UNLINK_FIXED' });
      expect(unlinked.preview.items[0].progress).toMatchObject({ resolution: 'PENDING', resolutionData: { occurrenceKey } });
      await CreditCardReconciliationSessionService.commit(context, sessionId, unlinked.session.revision, oldClientSelection);
      await restoreLegacyEncoding();
      await prisma.recurringTransaction.update({ where: { id: template.id }, data: { isActive: false } });
      const invalidated = await CreditCardReconciliationSessionService.get(context, 2027, 1);
      expect(invalidated.preview!.items[0].progress.resolution).toBe('PENDING');
      expect(invalidated.events).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'INVALIDATE' })]));
    } finally {
      await prisma.recurringTransaction.delete({ where: { id: template.id } });
    }
  });

  it('recognizes an exact imported charge on reset and re-upload even with a differently priced recurring alias', async () => {
    const template = await prisma.recurringTransaction.create({ data: {
      description: 'Armazenamento', amount: 69, type: 'EXPENSE', frequency: 'MONTHLY',
      startDate: new Date('2026-12-01T12:00:00Z'), nextDueDate: new Date('2027-01-10T12:00:00Z'),
      fromAccountId: accountId, categoryId, companyId, createdBy: userId
    } });
    try {
      await prisma.creditCardRecurringDescriptionAlias.create({ data: {
        companyId, accountId, fixedTemplateId: template.id, sourceType: 'NUBANK_CSV',
        sourceDescription: 'Dropbox AB12', normalizedSourceDescription: 'DROPBOX AB12', createdBy: userId
      } });
      const input = { sourceType: 'NUBANK_CSV' as const, targetReferenceYear: 2027, targetReferenceMonth: 1,
        fileName: 'janeiro.csv', fileBase64: nubankFile([['2027-01-05', 'Dropbox AB12', '68,76']]) };
      const started = await CreditCardReconciliationSessionService.start(context, input);
      const charge = started.preview.items[0];
      expect(charge).toMatchObject({ status: 'SIMILAR', reason: 'AMOUNT_DIVERGENCE' });
      const selected = [{ itemId: charge.id, action: 'IMPORT' as const, description: 'Compra avulsa do mesmo fornecedor', categoryId }];
      const imported = await CreditCardReconciliationSessionService.commit(context, started.session.id, started.session.revision, selected);
      expect(imported.commitResult.results[0].status).toBe('CREATED');
      const [createdId] = imported.commitResult.results[0].createdTransactionIds;
      await CreditCardReconciliationSessionService.reset(context, started.session.id, imported.session.revision);
      const uploaded = await CreditCardReconciliationSessionService.start(context, input);
      expect(uploaded.preview.items[0]).toMatchObject({ status: 'OK', reason: 'EXACT',
        progress: { resolution: 'CONFIRMED_EXISTING' }, matchedTransactions: [expect.objectContaining({ id: createdId, matchSource: 'TRANSACTION' })] });
      await expect(CreditCardReconciliationSessionService.commit(context, uploaded.session.id, uploaded.session.revision, selected))
        .rejects.toMatchObject({ code: 'ITEM_STATE_CONFLICT' });
      expect(await prisma.financialTransaction.count({ where: { companyId, fromAccountId: accountId } })).toBe(1);
    } finally {
      await prisma.recurringTransaction.delete({ where: { id: template.id } });
    }
  });

  it('suggests the materialized occurrence of a mapped series without duplicating its legacy projection', async () => {
    const date = new Date('2027-01-10T12:00:00Z');
    const template = await prisma.recurringTransaction.create({ data: {
      description: 'Armazenamento', amount: 69, type: 'EXPENSE', frequency: 'MONTHLY',
      startDate: new Date('2026-12-01T12:00:00Z'), nextDueDate: date,
      fromAccountId: accountId, categoryId, companyId, createdBy: userId
    } });
    try {
      const invoice = await prisma.creditCardInvoice.create({ data: {
        accountId, referenceYear: 2027, referenceMonth: 1, closingDate: date, dueDate: new Date('2027-01-15T12:00:00Z')
      } });
      const existing = await prisma.financialTransaction.create({ data: {
        description: 'Armazenamento', amount: 69, date, type: 'EXPENSE', fromAccountId: accountId,
        creditCardInvoiceId: invoice.id, recurringTransactionId: template.id, occurrenceKey: null, companyId, createdBy: userId
      } });
      await prisma.creditCardRecurringDescriptionAlias.create({ data: {
        companyId, accountId, fixedTemplateId: template.id, sourceType: 'NUBANK_CSV',
        sourceDescription: 'Dropbox AB12', normalizedSourceDescription: 'DROPBOX AB12', createdBy: userId
      } });
      const started = await CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_OFX', targetReferenceYear: 2027, targetReferenceMonth: 1,
        fileName: 'janeiro.ofx', fileBase64: creditCardOfx([
          { id: 'dropbox', date: '20270105', amount: '-68.76', description: 'Dropbox AB12' }
        ], { endDate: '20270131120000[-3:BRT]' }).toString('base64')
      });
      const reopened = await CreditCardReconciliationSessionService.get(context, 2027, 1);
      for (const preview of [started.preview, reopened.preview!]) {
        expect(preview.items[0]).toMatchObject({
          status: 'SIMILAR', reason: 'AMOUNT_DIVERGENCE', progress: { resolution: 'PENDING' },
          matchedTransactions: [expect.objectContaining({ matchSource: 'TRANSACTION', id: existing.id, fixedTemplateId: template.id })]
        });
      }
    } finally {
      await prisma.financialTransaction.deleteMany({ where: { companyId, recurringTransactionId: template.id } });
      await prisma.recurringTransaction.delete({ where: { id: template.id } });
    }
  });

  it('automatically persists a unique projected fixed match as terminal progress', async () => {
    const fixedTemplate = await prisma.recurringTransaction.create({
      data: {
        description: 'Assinatura',
        amount: 25,
        type: TransactionType.EXPENSE,
        frequency: 'MONTHLY',
        dayOfMonth: 5,
        startDate: new Date('2026-01-05T12:00:00.000Z'),
        nextDueDate: new Date('2026-08-05T12:00:00.000Z'),
        fromAccountId: accountId,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const alias = await prisma.creditCardRecurringDescriptionAlias.create({
      data: {
        companyId,
        accountId,
        fixedTemplateId: fixedTemplate.id,
        sourceType: 'NUBANK_CSV',
        sourceDescription: 'Assinatura',
        normalizedSourceDescription: 'ASSINATURA',
        createdBy: userId
      }
    });
    const fixedPreview = {
      statement: {
        sourceType: 'NUBANK_CSV',
        fileName: 'fixed.csv',
        dueDate: '2026-08-15T12:00:00.000Z',
        totalAmount: '25',
        parsedNetAmount: '25',
        referenceYear: 2026,
        referenceMonth: 8
      },
      summary: {
        totalItems: 1,
        okCount: 1,
        similarCount: 0,
        pendingCount: 0,
        notImportableCount: 0,
        importableCount: 1,
        importableAmount: '25',
        okAmount: '25',
        similarAmount: '0',
        pendingAmount: '0',
        notImportableAmount: '0'
      },
      items: [{
        id: 'item-0001',
        sequence: 1,
        status: 'OK',
        reason: 'MAPPED_FIXED',
        kind: 'PURCHASE',
        direction: 'DEBIT',
        amount: '25',
        signedAmount: '25',
        purchaseDate: '2026-08-05T12:00:00.000Z',
        datePrecision: 'PURCHASE_DATE',
        installmentNumber: null,
        totalInstallments: null,
        sourceDescription: 'Assinatura',
        sourceSection: 'PURCHASES',
        cardSuffix: null,
        canImport: true,
        nonImportableReason: null,
        categorySuggestion: {
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          categoryIcon: null,
          source: null,
          reason: null
        },
        matchedTransactions: [{
          matchKey: `projected-fixed:${fixedTemplate.id}:${fixedTemplate.id}:2026-08`,
          matchSource: 'PROJECTED_FIXED',
          id: null,
          fixedTemplateId: fixedTemplate.id,
          occurrenceKey: `${fixedTemplate.id}:2026-08`,
          description: 'Assinatura',
          amount: '25',
          date: '2026-08-05T12:00:00.000Z',
          status: 'PENDING',
          installmentNumber: null,
          totalInstallments: null,
          purchaseGroupId: null,
          invoiceReference: '08/2026',
          invoiceStatus: 'OPEN'
        }]
      }]
    } as any;
    const previewSpy = jest.spyOn(
      CreditCardStatementReconciliationService,
      'buildPreview'
    ).mockResolvedValue(fixedPreview);

    try {
      const started = await CreditCardReconciliationSessionService.start(context, {
        sourceType: 'NUBANK_CSV',
        targetReferenceYear: 2026,
        targetReferenceMonth: 8,
        fileBase64: nubankFile([['2026-08-05', 'Assinatura', '25,00']]),
        fileName: 'fixed.csv'
      });

      expect(started.progress).toMatchObject({ linkedFixedCount: 1, pendingCount: 0 });
      expect(started.preview.items[0].progress).toMatchObject({
        resolution: 'LINKED_FIXED',
        terminal: true,
        resolutionData: {
          mode: 'PROJECTED_MATCH',
          fixedTemplateId: fixedTemplate.id
        }
      });
      expect(started.events.some((event: any) => event.action === 'AUTO_LINK_FIXED')).toBe(true);

      const unlinked = await CreditCardReconciliationSessionService.decide(
        context,
        started.session.id,
        started.preview.items[0].id,
        { expectedRevision: started.session.revision, decision: 'UNLINK_FIXED' }
      );
      expect(unlinked.progress).toMatchObject({ linkedFixedCount: 0, pendingCount: 1 });
      expect(unlinked.preview.items[0]).toMatchObject({
        status: 'PENDING',
        progress: {
          resolution: 'PENDING',
          resolutionData: {
            mode: 'AUTO_MATCH_SUPPRESSED',
            suppressedResolution: 'LINKED_FIXED',
            matchKey: `projected-fixed:${fixedTemplate.id}:${fixedTemplate.id}:2026-08`,
            fixedTemplateId: fixedTemplate.id,
            occurrenceKey: `${fixedTemplate.id}:2026-08`
          }
        }
      });
      expect(unlinked.events.some((event: any) => event.action === 'UNLINK_FIXED')).toBe(true);
      expect(await prisma.creditCardRecurringDescriptionAlias.findUnique({
        where: { id: alias.id }
      })).not.toBeNull();
      const reloaded = await CreditCardReconciliationSessionService.get(context, 2026, 8);
      expect(reloaded.preview!.items[0]).toMatchObject({
        status: 'PENDING',
        operationalMatchState: 'SUPPRESSED',
        progress: { resolution: 'PENDING' }
      });

      const reassociated = await CreditCardReconciliationSessionService.commit(
        context,
        started.session.id,
        reloaded.session!.revision,
        [{ itemId: reloaded.preview!.items[0].id, action: 'LINK_FIXED' }]
      );
      expect(reassociated.commitResult.results[0]).toMatchObject({ status: 'LINKED_FIXED' });
      expect(reassociated.progress).toMatchObject({ linkedFixedCount: 1, pendingCount: 0 });
      expect(await prisma.creditCardRecurringDescriptionAlias.findUnique({
        where: { id: alias.id }
      })).not.toBeNull();

      previewSpy.mockClear();
      let previewCall = 0;
      let recurringLockRejected = false;
      previewSpy.mockImplementation(async () => {
        previewCall += 1;
        if (previewCall === 2) {
          try {
            await prisma.$transaction((otherTx) => otherTx.$queryRaw`
              SELECT id
              FROM "RecurringTransaction"
              WHERE id = ${fixedTemplate.id}
              FOR UPDATE NOWAIT
            `);
          } catch (error) {
            if (!isPostgresNowaitLockError(error)) {
              throw error;
            }
            recurringLockRejected = true;
          }
        }
        return fixedPreview;
      });
      const lockedReload = await CreditCardReconciliationSessionService.get(context, 2026, 8);
      expect(recurringLockRejected).toBe(true);
      expect(lockedReload.progress).toMatchObject({ linkedFixedCount: 1, pendingCount: 0 });
    } finally {
      await prisma.creditCardRecurringDescriptionAlias.deleteMany({ where: { id: alias.id } });
      await prisma.recurringTransaction.deleteMany({ where: { id: fixedTemplate.id } });
      previewSpy.mockRestore();
    }
  });

  it('treats an already-mapped LINK_FIXED race as terminal and idempotent', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Assinatura', '25,00']]),
      fileName: 'fixed-race.csv'
    });
    const fixedPreview = {
      ...started.preview,
      items: [{
        ...started.preview.items[0],
        status: 'OK',
        reason: 'MAPPED_FIXED',
        matchedTransactions: [{
          matchKey: 'projected-fixed:88:88:2026-08',
          matchSource: 'PROJECTED_FIXED',
          id: null,
          fixedTemplateId: 88,
          occurrenceKey: '88:2026-08',
          description: 'Assinatura',
          amount: '25',
          date: '2026-08-05T12:00:00.000Z',
          status: 'PENDING',
          installmentNumber: null,
          totalInstallments: null,
          purchaseGroupId: null,
          invoiceReference: '08/2026',
          invoiceStatus: 'OPEN'
        }]
      }]
    } as any;
    const previewSpy = jest.spyOn(
      CreditCardStatementReconciliationService,
      'buildPreview'
    ).mockResolvedValue(fixedPreview);
    const commitSpy = jest.spyOn(
      CreditCardStatementReconciliationService,
      'commit'
    ).mockResolvedValue({
      statement: fixedPreview.statement,
      summary: {
        selectedCount: 1,
        createdCount: 0,
        linkedFixedCount: 0,
        skippedDuplicateCount: 1,
        skippedNotImportableCount: 0,
        failedCount: 0
      },
      results: [{
        itemId: started.preview.items[0].id,
        status: 'SKIPPED_DUPLICATE',
        message: 'Descricao ja vinculada',
        createdTransactionIds: []
      }]
    });

    try {
      const committed = await CreditCardReconciliationSessionService.commit(
        context,
        started.session.id,
        started.session.revision,
        [{ itemId: started.preview.items[0].id, action: 'LINK_FIXED' }]
      );
      expect(committed.progress).toMatchObject({ linkedFixedCount: 1, pendingCount: 0 });
      expect(committed.preview.items[0].progress.resolutionData).toMatchObject({
        mode: 'ALREADY_MAPPED'
      });
    } finally {
      commitSpy.mockRestore();
      previewSpy.mockRestore();
    }
  });

  it('claims only the target anchor of an imported installment group', async () => {
    const first = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-06-05', 'Notebook - Parcela 3/5', '100,00']]),
      fileName: 'installment-3.csv'
    });
    const committed = await CreditCardReconciliationSessionService.commit(
      context,
      first.session.id,
      first.session.revision,
      [{
        itemId: first.preview.items[0].id,
        action: 'IMPORT',
        description: 'Notebook',
        categoryId
      }]
    );
    const createdTransactionIds = committed.commitResult.results[0].createdTransactionIds;
    expect(createdTransactionIds).toHaveLength(5);

    const claims = await prisma.creditCardReconciliationItemTransaction.findMany({
      where: { transactionId: { in: createdTransactionIds } },
      include: { transaction: true }
    });
    expect(claims).toHaveLength(1);
    expect(claims[0].transaction?.installmentNumber).toBe(3);

    const fourthInstallment = await prisma.financialTransaction.findFirstOrThrow({
      where: {
        id: { in: createdTransactionIds },
        installmentNumber: 4
      }
    });
    const second = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 9,
      fileBase64: nubankFile([['2026-06-05', 'Notebook - Parcela 4/5', '100,00']]),
      fileName: 'installment-4.csv'
    });
    expect(second.progress).toMatchObject({ confirmedExistingCount: 1, pendingCount: 0 });
    expect(second.preview.items[0].progress).toMatchObject({
      resolution: 'CONFIRMED_EXISTING',
      transactionIds: [fourthInstallment.id],
      resolutionData: { mode: 'AUTO_EXACT', transactionId: fourthInstallment.id }
    });
  });

  it('rolls back earlier installments and the checkpoint when a later installment fails', async () => {
    const publishSpy = jest.spyOn(
      FinancialTransactionService,
      'publishDeferredCommitEffects'
    );
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-06-05', 'Notebook - Parcela 3/5', '100,00']]),
      fileName: 'atomic-installment.csv'
    });
    const futureSettledInvoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 9,
        closingDate: new Date('2026-09-10T12:00:00.000Z'),
        dueDate: new Date('2026-09-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.PAID,
        settlementType: 'EXTERNAL',
        settledAt: new Date('2026-09-15T12:00:00.000Z'),
        totalAmount: 0
      }
    });

    await expect(CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      [{
        itemId: started.preview.items[0].id,
        action: 'IMPORT',
        description: 'Notebook',
        categoryId
      }]
    )).rejects.toThrow('fatura selecionada ja esta paga');

    expect(await prisma.financialTransaction.count({ where: { companyId } })).toBe(0);
    expect(await prisma.creditCardInvoice.count({ where: { accountId } })).toBe(1);
    const afterRollback = await CreditCardReconciliationSessionService.get(context, 2026, 8);
    expect(afterRollback.session).toMatchObject({
      revision: started.session.revision,
      status: 'OPEN'
    });
    expect(afterRollback.preview?.items[0].progress.resolution).toBe('PENDING');
    expect(afterRollback.events.some((event) => event.action === 'COMMIT_FAILED')).toBe(true);
    expect(publishSpy).not.toHaveBeenCalled();

    await prisma.creditCardInvoice.update({
      where: { id: futureSettledInvoice.id },
      data: {
        status: CreditCardInvoiceStatus.CLOSED,
        settlementType: null,
        settledAt: null
      }
    });
    const retried = await CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      [{
        itemId: started.preview.items[0].id,
        action: 'IMPORT',
        description: 'Notebook',
        categoryId
      }]
    );
    expect(retried.commitResult.summary.createdCount).toBe(1);
    expect(retried.commitResult.results[0].createdTransactionIds).toHaveLength(5);
    expect(retried.progress).toMatchObject({ importedCount: 1, pendingCount: 0 });
    expect(publishSpy).toHaveBeenCalledTimes(1);
    publishSpy.mockRestore();
  });

  it('rejects commit when the target becomes paid after the session starts', async () => {
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-05', 'Mercado', '45,90']]),
      fileName: 'paid-after-start.csv'
    });
    await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.PAID,
        settlementType: 'EXTERNAL',
        settledAt: new Date('2026-08-15T12:00:00.000Z'),
        totalAmount: 0
      }
    });

    await expect(CreditCardReconciliationSessionService.commit(
      context,
      started.session.id,
      started.session.revision,
      [{
        itemId: started.preview.items[0].id,
        description: 'Mercado',
        categoryId
      }]
    )).rejects.toMatchObject({ code: 'SESSION_TARGET_PAID' });
  });

  it('blocks invoice payment while a reconciliation commit token is active', async () => {
    const invoice = await prisma.creditCardInvoice.create({
      data: {
        accountId,
        referenceYear: 2026,
        referenceMonth: 8,
        closingDate: new Date('2026-08-10T12:00:00.000Z'),
        dueDate: new Date('2026-08-15T12:00:00.000Z'),
        status: CreditCardInvoiceStatus.CLOSED,
        totalAmount: 50
      }
    });
    await prisma.financialTransaction.create({
      data: {
        description: 'Compra da fatura',
        amount: 50,
        date: new Date('2026-08-04T12:00:00.000Z'),
        effectiveDate: new Date('2026-08-04T12:00:00.000Z'),
        type: TransactionType.EXPENSE,
        status: TransactionStatus.COMPLETED,
        fromAccountId: accountId,
        creditCardInvoiceId: invoice.id,
        categoryId,
        companyId,
        createdBy: userId
      }
    });
    const payer = await prisma.financialAccount.create({
      data: {
        name: 'Conta pagadora',
        type: 'CHECKING',
        balance: 1000,
        companyId
      }
    });
    const started = await CreditCardReconciliationSessionService.start(context, {
      sourceType: 'NUBANK_CSV',
      targetReferenceYear: 2026,
      targetReferenceMonth: 8,
      fileBase64: nubankFile([['2026-08-04', 'Compra da fatura', '50,00']]),
      fileName: 'active-commit.csv'
    });
    await prisma.creditCardReconciliationSession.update({
      where: { id: started.session.id },
      data: {
        activeMutationToken: '00000000-0000-4000-8000-000000000001',
        activeMutationAt: new Date()
      }
    });

    await expect(CreditCardInvoiceService.payInvoice({
      invoiceId: invoice.id,
      fromAccountId: payer.id,
      companyId,
      userId
    })).rejects.toThrow('conciliacao desta fatura esta em processamento');
  });
});
