import { Request, Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAccountAccess } from '../middlewares/financial-access.middleware';
import { requireFeaturePermission } from '../middlewares/feature-permission.middleware';
import { BankContext } from '../services/bank-reconciliation.service';
import {
  cardOptions,
  checkBalance,
  linkAccount,
  listLinks,
  OpenFinanceError,
  options,
  registerConnection,
  removeConnection,
  unlink
} from '../services/open-finance-access';
import { listCardBills } from '../services/open-finance-card';
import { importStatement, previewStatement } from '../services/open-finance-statement';
import { PluggyError } from '../services/pluggy-client';

const router = Router();
const month = z.string().regex(/^(20\d{2}|21\d{2}|2200)-(0[1-9]|1[0-2])$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const connectionId = z.number().int().positive().max(2147483647);
const selection = z
  .object({
    month,
    token: digest,
    ids: z
      .array(digest)
      .min(1)
      .max(5000)
      .refine((ids) => ids.length === new Set(ids).size)
  })
  .strict();

function endpoint(run: (context: BankContext, body: unknown) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    const { companyId, userId, role, appKey } = req.user;
    if (!companyId || !userId || appKey !== 'ZENIT_CASH')
      return res.status(403).json({ error: 'Selecione o espaço do Cash.' });
    try {
      const accountId =
        req.params.id === undefined ? 0 : z.coerce.number().int().positive().max(2147483647).parse(req.params.id);
      return res.json(await run({ companyId, userId, role, accountId }, req.body));
    } catch (error) {
      if (error instanceof OpenFinanceError) return res.status(error.status).json({ error: error.message });
      if (error instanceof PluggyError) return res.status(502).json({ error: error.message });
      if (error instanceof z.ZodError)
        return res.status(400).json({ error: 'Confira a conta, o mês e os movimentos selecionados.' });
      if (error instanceof Error && 'code' in error && error.code === 'P2002' && req.path.endsWith('/link')) {
        return res
          .status(409)
          .json({
            error: 'Uma das contas já está vinculada. Desvincule a conta anterior antes de criar outro vínculo.'
          });
      }
      if (
        error instanceof Error &&
        'code' in error &&
        ['P2002', 'P2003', 'P2025', 'P2034'].includes(String(error.code))
      ) {
        return res
          .status(409)
          .json({ error: 'Já existe um vínculo ou os dados mudaram. Atualize a tela e confira.' });
      }
      return res.status(500).json({ error: 'Não foi possível concluir a operação de Open Finance.' });
    }
  };
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(requireFeaturePermission('FINANCIAL_ACCOUNTS'));
router.get('/links', endpoint(listLinks));
router.use(
  rateLimit({
    windowMs: 60_000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `open-finance:${req.user.companyId}:${req.user.userId}`,
    message: { error: 'Aguarde um minuto antes de consultar novamente.' }
  })
);
router.post(
  '/connections',
  endpoint((owner, body) =>
    registerConnection(
      owner,
      z.object({ itemId: z.string().trim().uuid().toLowerCase() }).strict().parse(body).itemId
    )
  )
);
router.delete(
  '/connections/:id',
  endpoint((owner) => removeConnection(owner, owner.accountId))
);
router.post(
  '/card-options',
  endpoint((owner, body) => cardOptions(owner, z.object({ connectionId }).strict().parse(body).connectionId))
);
router.use('/accounts/:id', requireAccountAccess());
router.get('/accounts/:id/bills', endpoint(listCardBills));
router.post('/accounts/:id/options', endpoint(options));
router.post(
  '/accounts/:id/link',
  endpoint((c, body) => {
    const input = z.object({ key: digest, connectionId: connectionId.optional() }).strict().parse(body);
    return linkAccount(c, input.key, input.connectionId);
  })
);
router.delete('/accounts/:id/link', endpoint(unlink));
router.post('/accounts/:id/balance', endpoint(checkBalance));
router.post(
  '/accounts/:id/preview',
  endpoint((c, body) => previewStatement(c, z.object({ month }).strict().parse(body).month))
);
router.post(
  '/accounts/:id/import',
  endpoint((c, body) => {
    const input = selection.parse(body);
    return importStatement(c, input.month, input.token, input.ids);
  })
);

export default router;
