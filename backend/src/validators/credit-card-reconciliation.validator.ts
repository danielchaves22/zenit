import { z } from 'zod';
import { CreditCardCreditKind } from '@prisma/client';

const sourceTypeSchema = z.enum(['CAIXA_PDF', 'BRADESCO_CSV', 'NUBANK_CSV', 'NUBANK_OFX'], {
  errorMap: () => ({ message: 'Fonte de conciliacao invalida' })
});

const fileBase64Schema = z
  .string()
  .min(1, 'Arquivo da fatura e obrigatorio')
  .max(10_000_000, 'Arquivo da fatura excede o tamanho suportado');

const targetReferenceYearSchema = z.coerce.number()
  .int('Ano da fatura-alvo deve ser um numero inteiro')
  .min(2000, 'Ano da fatura-alvo invalido')
  .max(2200, 'Ano da fatura-alvo invalido');

const targetReferenceMonthSchema = z.coerce.number()
  .int('Mes da fatura-alvo deve ser um numero inteiro')
  .min(1, 'Mes da fatura-alvo invalido')
  .max(12, 'Mes da fatura-alvo invalido');

const sessionIdSchema = z.coerce.number()
  .int('ID da sessao deve ser um numero inteiro')
  .positive('ID da sessao deve ser positivo');

const expectedRevisionSchema = z.coerce.number()
  .int('Revisao esperada deve ser um numero inteiro')
  .positive('Revisao esperada deve ser positiva');

const selectedItemSchema = z.object({
  itemId: z.string().trim().min(1, 'ID do item selecionado e obrigatorio').max(64),
  action: z.enum(['IMPORT', 'IMPORT_CREDIT', 'LINK_FIXED']).optional().default('IMPORT'),
  fixedTemplateId: z.number().int().positive().optional(),
  fixedTransactionId: z.number().int().positive().optional(),
  applyStatementAmount: z.literal(true).optional(),
  keepCashAmount: z.string().regex(/^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/)
    .refine(value => /[1-9]/.test(value), 'O valor do Cash deve ser positivo.').optional(),
  occurrenceKey: z.string().max(64).regex(/^[1-9]\d*:\d{4}-(0[1-9]|1[0-2])$/).optional(),
  description: z.string()
    .trim()
    .max(255, 'Descricao do lancamento deve ter no maximo 255 caracteres')
    .optional(),
  categoryId: z.coerce.number()
    .int('Categoria do lancamento deve ser um numero inteiro')
    .positive('Categoria do lancamento deve ser positiva')
    .optional(),
  creditKind: z.nativeEnum(CreditCardCreditKind).optional(),
  refundOfTransactionId: z.coerce.number().int().positive().optional()
}).superRefine((item, ctx) => {
  const action = item.action || 'IMPORT';
  if (item.fixedTemplateId !== undefined || item.occurrenceKey !== undefined || item.applyStatementAmount || item.fixedTransactionId !== undefined) {
    if (action !== 'LINK_FIXED' || !item.fixedTemplateId || !item.occurrenceKey?.startsWith(`${item.fixedTemplateId}:`)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['occurrenceKey'], message: 'Informe a ocorrência da fixa selecionada.' });
    }
  }
  if (item.keepCashAmount !== undefined && (!item.fixedTransactionId || item.applyStatementAmount)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['keepCashAmount'], message: 'Para manter o valor, selecione uma fixa já lançada sem aplicar o valor da fatura.' });
  }
  if (item.fixedTransactionId !== undefined && !item.applyStatementAmount && item.keepCashAmount === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['applyStatementAmount'], message: 'Escolha entre manter o valor do Cash e aplicar o valor da fatura.' });
  }
  if (action === 'LINK_FIXED') {
    return;
  }

  if (!item.description?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['description'],
      message: 'Descricao do lancamento e obrigatoria'
    });
  }

  if (action === 'IMPORT' && !item.categoryId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['categoryId'],
      message: 'Categoria do lancamento deve ser informada'
    });
  }


  if (action === 'IMPORT_CREDIT' && !item.creditKind) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['creditKind'],
      message: 'Natureza do credito deve ser informada'
    });
  }

  if (
    action === 'IMPORT_CREDIT' &&
    item.creditKind === CreditCardCreditKind.REFUND &&
    !item.refundOfTransactionId
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['refundOfTransactionId'],
      message: 'Selecione a compra original do estorno'
    });
  }

  if (item.creditKind !== CreditCardCreditKind.REFUND && item.refundOfTransactionId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['refundOfTransactionId'],
      message: 'Somente estornos podem ser vinculados a uma compra'
    });
  }
});

export const previewCreditCardReconciliationSchema = z.object({
  accountId: z.coerce.number()
    .int('ID da conta deve ser um numero inteiro')
    .positive('ID da conta deve ser positivo'),
  sourceType: sourceTypeSchema,
  targetReferenceYear: targetReferenceYearSchema,
  targetReferenceMonth: targetReferenceMonthSchema,
  fileBase64: fileBase64Schema,
  fileName: z.string()
    .max(255, 'Nome do arquivo deve ter no maximo 255 caracteres')
    .optional()
    .nullable()
});

export const commitCreditCardReconciliationSchema = z.object({
  accountId: z.coerce.number()
    .int('ID da conta deve ser um numero inteiro')
    .positive('ID da conta deve ser positivo'),
  sourceType: sourceTypeSchema,
  targetReferenceYear: targetReferenceYearSchema,
  targetReferenceMonth: targetReferenceMonthSchema,
  fileBase64: fileBase64Schema,
  fileName: z.string()
    .max(255, 'Nome do arquivo deve ter no maximo 255 caracteres')
    .optional()
    .nullable(),
  selectedItems: z.array(selectedItemSchema)
    .min(1, 'Selecione ao menos um item para importar')
    .max(500, 'Quantidade maxima de itens excedida')
});

const sessionTarget = z.object({
  accountId: z.coerce.number().int().positive(),
  targetReferenceYear: targetReferenceYearSchema,
  targetReferenceMonth: targetReferenceMonthSchema,
  replace: z.boolean().optional().default(false),
  expectedSessionId: sessionIdSchema.optional(),
  expectedRevision: expectedRevisionSchema.optional()
});

const movementKey = z.string().regex(/^[a-f0-9]{64}$/, 'Identificador do Open Finance inválido.');
const provisionalKeys = z.array(movementKey).max(5000)
  .refine(keys => new Set(keys).size === keys.length, 'Há compras repetidas na seleção.');

// Movement keys select evidence. Only the server can supply the actual statement data.
export const startCreditCardReconciliationSessionSchema = z.discriminatedUnion('sourceType', [
  sessionTarget.extend({
    sourceType: sourceTypeSchema,
    fileBase64: fileBase64Schema,
    fileName: z.string().trim().min(1, 'Nome do arquivo e obrigatorio').max(255)
  }),
  sessionTarget.extend({
    sourceType: z.literal('OPEN_FINANCE'),
    billKey: movementKey.optional(),
    provisionalItemKeys: provisionalKeys.optional()
  }).strict()
]).superRefine((value, ctx) => {
  if (value.sourceType === 'OPEN_FINANCE' &&
      ((value.billKey === undefined) === (value.provisionalItemKeys === undefined) ||
       value.provisionalItemKeys?.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['provisionalItemKeys'],
      message: 'Selecione uma fatura do banco ou as compras para iniciar a provisória.' });
  }
  if (!value.replace) {
    return;
  }

  if (!value.expectedSessionId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['expectedSessionId'],
      message: 'Informe a sessao esperada para substituir o arquivo'
    });
  }

  if (!value.expectedRevision) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['expectedRevision'],
      message: 'Informe a revisao esperada para substituir o arquivo'
    });
  }
});

export const getCreditCardReconciliationSessionSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  referenceYear: targetReferenceYearSchema,
  referenceMonth: targetReferenceMonthSchema
});

const refreshTarget = z.object({
  accountId: z.coerce.number().int().positive(),
  sessionId: sessionIdSchema,
  expectedRevision: expectedRevisionSchema,
  previewToken: z.string().regex(/^[a-f0-9]{64}$/, 'Prévia de atualização inválida.').optional()
}).strict();

// A new bill key is accepted by the service only when promoting a provisional session.
export const refreshCreditCardReconciliationSessionSchema = z.discriminatedUnion('sourceType', [
  refreshTarget.extend({
    sourceType: sourceTypeSchema,
    fileBase64: fileBase64Schema,
    fileName: z.string().trim().min(1, 'Nome do arquivo e obrigatorio').max(255)
  }),
  refreshTarget.extend({
    sourceType: z.literal('OPEN_FINANCE'),
    billKey: movementKey.optional(),
    provisionalItemKeys: provisionalKeys.optional()
  })
]).refine(value => value.sourceType !== 'OPEN_FINANCE' ||
  value.billKey === undefined || value.provisionalItemKeys === undefined,
  'Escolha entre continuar a provisória e usar a fatura definitiva.');

export const commitCreditCardReconciliationSessionSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  sessionId: sessionIdSchema,
  expectedRevision: expectedRevisionSchema,
  selectedItems: z.array(selectedItemSchema)
    .min(1, 'Selecione ao menos um item para importar')
    .max(500, 'Quantidade maxima de itens excedida')
});

export const decideCreditCardReconciliationItemSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  sessionId: sessionIdSchema,
  itemId: z.string().trim().min(1).max(64),
  expectedRevision: expectedRevisionSchema,
  decision: z.enum([
    'TRANSFER_PREVIOUS',
    'REVIEW_DISTINCT',
    'CONFIRM_EXISTING',
    'IGNORE',
    'RESTORE',
    'UNCONFIRM_EXISTING',
    'UNLINK_FIXED'
  ]),
  previousDecisionToken: movementKey.optional(),
  transactionIds: z.array(z.coerce.number().int().positive()).max(50).optional()
}).superRefine((value, ctx) => {
  if ((value.decision === 'TRANSFER_PREVIOUS' || value.decision === 'REVIEW_DISTINCT') !== !!value.previousDecisionToken) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['previousDecisionToken'],
      message: 'Confira novamente a decisão que deseja transferir.' });
  }
  const transactionIds = value.transactionIds || [];
  if (value.decision === 'CONFIRM_EXISTING' && transactionIds.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['transactionIds'],
      message: 'Informe ao menos um lancamento existente para confirmar'
    });
  }

  if (new Set(transactionIds).size !== transactionIds.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['transactionIds'],
      message: 'Lancamentos repetidos nao sao permitidos'
    });
  }

  if (value.decision !== 'CONFIRM_EXISTING' && transactionIds.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['transactionIds'],
      message: 'Lancamentos so podem ser informados ao confirmar uma correspondencia'
    });
  }
});

export const updateCreditCardReconciliationSessionStatusSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  sessionId: sessionIdSchema,
  expectedRevision: expectedRevisionSchema,
  status: z.enum(['OPEN', 'COMPLETED'])
});

export const resetCreditCardReconciliationSessionSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  sessionId: sessionIdSchema,
  expectedRevision: expectedRevisionSchema,
  confirmed: z.literal(true)
});

export const analyzeCreditCardReconciliationValuesSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  sessionId: sessionIdSchema,
  expectedRevision: expectedRevisionSchema
});

export type PreviewCreditCardReconciliationData = z.infer<typeof previewCreditCardReconciliationSchema>;
export type CommitCreditCardReconciliationData = z.infer<typeof commitCreditCardReconciliationSchema>;
export type StartCreditCardReconciliationSessionData = z.infer<typeof startCreditCardReconciliationSessionSchema>;
export type CommitCreditCardReconciliationSessionData = z.infer<typeof commitCreditCardReconciliationSessionSchema>;
export type DecideCreditCardReconciliationItemData = z.infer<typeof decideCreditCardReconciliationItemSchema>;
export type AnalyzeCreditCardReconciliationValuesData = z.infer<typeof analyzeCreditCardReconciliationValuesSchema>;
