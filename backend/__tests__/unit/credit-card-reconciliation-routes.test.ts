import financialRouter from '../../src/routes/financial.routes';
import {
  analyzeCreditCardReconciliationValues,
  commitCreditCardReconciliation,
  commitCreditCardReconciliationSession,
  refreshCreditCardReconciliationSession
} from '../../src/controllers/credit-card-reconciliation.controller';
import CreditCardStatementReconciliationService, {
  CreditCardReconciliationItemCommitError
} from '../../src/services/credit-card-statement-reconciliation.service';
import CreditCardReconciliationSessionService, {
  CreditCardReconciliationSessionError
} from '../../src/services/credit-card-reconciliation-session.service';

function validationMiddleware(path: string, method: 'get' | 'post') {
  const layer = (financialRouter as any).stack.find(
    (entry: any) => entry.route?.path === path && entry.route.methods?.[method]
  );
  if (!layer) {
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  }

  const routeStack = layer.route.stack;
  return routeStack[routeStack.length - 2].handle as Function;
}

function responseDouble() {
  const response: any = {
    set: jest.fn(() => response),
    status: jest.fn(() => response),
    json: jest.fn(() => response)
  };
  return response;
}

describe('credit-card reconciliation session route validation boundaries', () => {
  describe('refresh of an existing statement', () => {
    const path = '/credit-cards/:accountId/reconciliation/sessions/:sessionId/refresh';
    const file = { sourceType: 'NUBANK_CSV', fileBase64: 'YQ==', fileName: 'invoice.csv' };
    const bank = { sourceType: 'OPEN_FINANCE' };
    const previewToken = 'a'.repeat(64);

    it.each([bank, file, { ...bank, previewToken }, { ...file, previewToken },
      { ...bank, billKey: 'b'.repeat(64) }, { ...bank, provisionalItemKeys: [] },
      { ...bank, previewToken, provisionalItemKeys: ['c'.repeat(64)] }])(
      'takes only the authorized target and the review input for %j',
      (input) => {
        const req: any = {
          method: 'POST', params: { accountId: '12', sessionId: '34' },
          query: { sessionId: '99', previewToken: 'f'.repeat(64) },
          body: { ...input, expectedRevision: '2', accountId: '88', sessionId: '77' }
        };
        const next = jest.fn();
        validationMiddleware(path, 'post')(req, responseDouble(), next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(req.params).toEqual({ accountId: 12, sessionId: 34 });
        expect(req.body).toEqual({ ...input, expectedRevision: 2 });
      }
    );

    it.each([
      { ...bank, billKey: 'b'.repeat(64), provisionalItemKeys: [] },
      { ...bank, provisionalItemKeys: ['a'.repeat(64), 'a'.repeat(64)] },
      { ...bank, billKey: 'invalid' },
      { ...bank, fileName: 'fake.json', fileBase64: 'YQ==' },
      { ...bank, movements: [] },
      { ...file, targetReferenceMonth: 7 },
      { ...file, replace: true },
      { ...file, fileName: ' ' },
      { ...file, fileBase64: undefined },
      { ...bank, previewToken: '' },
      { ...file, previewToken: 'x'.repeat(64) },
      { ...bank, expectedRevision: 0 }
    ])('rejects invalid or unreviewed overrides for %j', (input) => {
      const req = {
        method: 'POST', params: { accountId: '12', sessionId: '34' }, query: {},
        body: { expectedRevision: 1, ...input }
      };
      const next = jest.fn();
      const response = responseDouble();
      validationMiddleware(path, 'post')(req, response, next);
      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(400);
    });

    it('passes the authenticated scope and returns stale previews as non-cacheable conflicts', async () => {
      const refresh = jest.spyOn(CreditCardReconciliationSessionService, 'refresh')
        .mockRejectedValueOnce(new CreditCardReconciliationSessionError('Prévia desatualizada', 'REVISION_CONFLICT', 409));
      const user = { companyId: 1, userId: 2, role: 'ADMIN', appKey: 'ZENIT_CASH' };
      const body = { ...bank, expectedRevision: 2, previewToken };
      const response = responseDouble();
      try {
        await refreshCreditCardReconciliationSession({
          user, params: { accountId: '12', sessionId: '34' }, body
        } as any, response);
        expect(refresh).toHaveBeenCalledWith({ ...user, accountId: 12 }, 34, body);
        expect(response.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
        expect(response.status).toHaveBeenCalledWith(409);
        expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      } finally {
        refresh.mockRestore();
      }
    });
  });

  it.each([
    [{}, true],
    [{ fileBase64: 'YQ==', fileName: 'fake.json' }, false],
    [{ movements: [] }, false],
    [{ billKey: 'invalid' }, false],
    [{ replace: true }, false]
  ])('only accepts the server bill key for Open Finance %j', (extra, accepted) => {
    const validate = validationMiddleware('/credit-cards/:accountId/reconciliation/sessions', 'post');
    const req: any = {
      method: 'POST', params: { accountId: '12' }, query: {},
      body: { sourceType: 'OPEN_FINANCE', targetReferenceYear: 2026, targetReferenceMonth: 8,
        billKey: 'b'.repeat(64), ...extra }
    };
    const next = jest.fn();
    validate(req, responseDouble(), next);
    expect(next).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });
  it.each([
    [{ provisionalItemKeys: ['a'.repeat(64)] }, true],
    [{ provisionalItemKeys: [] }, false],
    [{ provisionalItemKeys: ['invalid'] }, false],
    [{ provisionalItemKeys: ['a'.repeat(64), 'a'.repeat(64)] }, false],
    [{ provisionalItemKeys: ['a'.repeat(64)], billKey: 'b'.repeat(64) }, false],
    [{ provisionalItemKeys: ['a'.repeat(64)], totalAmount: '1.00' }, false],
    [{}, false]
  ])('accepts only a non-empty selection of unique unassigned keys for provisional start %j', (payload, accepted) => {
    const req = {
      method: 'POST', params: { accountId: '12' }, query: {},
      body: { sourceType: 'OPEN_FINANCE', targetReferenceYear: 2026, targetReferenceMonth: 8, ...payload }
    };
    const next = jest.fn();
    validationMiddleware('/credit-cards/:accountId/reconciliation/sessions', 'post')(req, responseDouble(), next);
    expect(next).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });
  it.each([
    [{ decision: 'TRANSFER_PREVIOUS', previousDecisionToken: 'c'.repeat(64) }, true],
    [{ decision: 'REVIEW_DISTINCT', previousDecisionToken: 'c'.repeat(64) }, true],
    [{ decision: 'TRANSFER_PREVIOUS' }, false],
    [{ decision: 'REVIEW_DISTINCT', previousDecisionToken: 'no' }, false],
    [{ decision: 'TRANSFER_PREVIOUS', previousDecisionToken: 'c'.repeat(64), transactionIds: [5] }, false],
    [{ decision: 'IGNORE', previousDecisionToken: 'c'.repeat(64) }, false]
  ])('requires a review token and rejects client-supplied transfer targets %j', (payload, accepted) => {
    const req = {
      method: 'POST', params: { accountId: '12', sessionId: '34', itemId: 'bank-item' }, query: {},
      body: { expectedRevision: 3, ...payload }
    };
    const next = jest.fn();
    validationMiddleware('/credit-cards/:accountId/reconciliation/sessions/:sessionId/items/:itemId/decision',
      'post')(req, responseDouble(), next);
    expect(next).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });
  it('blocks the mutable legacy commit endpoint', async () => {
    const commitSpy = jest.spyOn(CreditCardStatementReconciliationService, 'commit');
    const response = responseDouble();

    await commitCreditCardReconciliation({} as any, response);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'PERSISTED_RECONCILIATION_SESSION_REQUIRED'
    }));
    expect(commitSpy).not.toHaveBeenCalled();
    commitSpy.mockRestore();
  });

  it('returns the actionable item identity when an atomic item creation fails', async () => {
    const error = new CreditCardReconciliationItemCommitError(
      'item-0042',
      'Falha ao processar "Notebook": a fatura futura esta liquidada'
    );
    const commitSpy = jest.spyOn(
      CreditCardReconciliationSessionService,
      'commit'
    ).mockRejectedValueOnce(error);
    const response = responseDouble();
    const req: any = {
      user: { companyId: 1, userId: 2 },
      params: { accountId: '3', sessionId: '4' },
      body: { expectedRevision: 1, selectedItems: [] }
    };

    try {
      await commitCreditCardReconciliationSession(req, response);

      expect(response.status).toHaveBeenCalledWith(400);
      expect(response.json).toHaveBeenCalledWith({
        error: error.message,
        code: 'ITEM_COMMIT_FAILED',
        itemId: 'item-0042'
      });
    } finally {
      commitSpy.mockRestore();
    }
  });

  it.each(['NUBANK_CSV', 'NUBANK_OFX'])(
    'accepts %s while taking accountId only from the authorized POST path',
    (sourceType) => {
      const validate = validationMiddleware(
        '/credit-cards/:accountId/reconciliation/sessions',
        'post'
      );
      const req: any = {
        method: 'POST',
        params: { accountId: '12' },
        query: { accountId: '999' },
        body: {
          accountId: '888',
          sourceType,
          targetReferenceYear: 2026,
          targetReferenceMonth: 8,
          fileBase64: 'YQ==',
          fileName: sourceType === 'NUBANK_OFX' ? 'invoice.ofx' : 'invoice.csv'
        }
      };
      const next = jest.fn();

      validate(req, responseDouble(), next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(req.params.accountId).toBe(12);
      expect(req.body.sourceType).toBe(sourceType);
      expect(req.body.accountId).toBeUndefined();
      expect(req.query.accountId).toBe('999');
    }
  );

  it('validates resume identifiers only from GET path params', () => {
    const validate = validationMiddleware(
      '/credit-cards/:accountId/reconciliation/sessions/:referenceYear/:referenceMonth',
      'get'
    );
    const req: any = {
      method: 'GET',
      params: {
        accountId: '12',
        referenceYear: '2026',
        referenceMonth: '8'
      },
      query: {
        accountId: '999',
        referenceYear: '2099',
        referenceMonth: '1'
      },
      body: {}
    };
    const next = jest.fn();

    validate(req, responseDouble(), next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.params).toEqual({ accountId: 12, referenceYear: 2026, referenceMonth: 8 });
    expect(req.query).toEqual({ accountId: '999', referenceYear: '2099', referenceMonth: '1' });
  });

  it('requests the AI opinion only for the authorized session and expected revision', async () => {
    const analyzeSpy = jest.spyOn(
      CreditCardReconciliationSessionService,
      'analyzeValues'
    ).mockResolvedValueOnce({
      sessionId: 4,
      revision: 3,
      generatedAt: '2026-09-10T12:00:00.000Z',
      analysis: {
        headline: 'Valores conferidos',
        summary: 'A diferença está explicada.',
        findings: [],
        model: 'gpt-4o-mini'
      }
    });
    const response = responseDouble();
    const req: any = {
      user: { companyId: 1, userId: 2 },
      params: { accountId: '3', sessionId: '4' },
      body: { expectedRevision: 3 }
    };

    try {
      await analyzeCreditCardReconciliationValues(req, response);

      expect(analyzeSpy).toHaveBeenCalledWith(
        { accountId: 3, companyId: 1, userId: 2 },
        4,
        3
      );
      expect(response.status).toHaveBeenCalledWith(200);
    } finally {
      analyzeSpy.mockRestore();
    }
  });

  it('validates value-analysis identifiers from path and the revision from the body', () => {
    const validate = validationMiddleware(
      '/credit-cards/:accountId/reconciliation/sessions/:sessionId/value-analysis',
      'post'
    );
    const req: any = {
      method: 'POST',
      params: { accountId: '12', sessionId: '34' },
      query: {},
      body: { expectedRevision: '5' }
    };
    const next = jest.fn();

    validate(req, responseDouble(), next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.params).toEqual({ accountId: 12, sessionId: 34 });
    expect(req.body.expectedRevision).toBe(5);
  });
});
