import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';

interface DescriptionSuggestionRequest {
  companyId: number;
  userId: number;
  sourceDescriptions: string[];
  existingTx?: Prisma.TransactionClient;
}

function visibleAccounts(companyId: number, userId: number) {
  // Check current workspace membership, Cash access, and both sides of each linked transaction
  // in the same snapshot as the evidence. Never send descriptions from hidden accounts to the caller.
  return Prisma.sql`
      SELECT a.id
      FROM "UserCompany" m
      JOIN "FinancialAccount" a ON a."companyId" = m."companyId" AND a.purpose = 'GENERAL'
      JOIN "EcosystemApp" app ON app."appKey" = 'ZENIT_CASH' AND app."isActive"
      JOIN "CompanyAppEntitlement" e ON e."companyId" = m."companyId" AND e."appId" = app.id AND e.enabled
      JOIN "UserAppGrant" g ON g."companyId" = m."companyId" AND g."userId" = m."userId" AND g."appId" = app.id AND g.granted
      WHERE m."companyId" = ${companyId} AND m."userId" = ${userId}
        AND (m.role IN ('ADMIN', 'SUPERUSER') OR (m."manageFinancialAccounts" AND EXISTS (
          SELECT FROM "UserFinancialAccountAccess" p WHERE p."financialAccountId" = a.id
            AND p."userId" = m."userId" AND p."companyId" = m."companyId"
        )))
  `;
}

/** Return the description of the last explicitly reconciled transaction visible to this user. */
export async function loadReconciliationDescriptionSuggestions({
  companyId, userId, sourceDescriptions, existingTx
}: DescriptionSuggestionRequest): Promise<Map<string, string>> {
  const descriptions = [...new Set(sourceDescriptions.filter(text => text.trim()))];
  if (!descriptions.length) return new Map();
  const rows = await (existingTx ?? prisma).$queryRaw<Array<{ source: string; description: string }>>`
    WITH requested AS (
      SELECT source, cash_reconciliation_description_hash(source) AS hash
      FROM unnest(${descriptions}::text[]) AS inputs(source)
    ), visible_accounts AS (${visibleAccounts(companyId, userId)}), evidence AS (
      SELECT h."sourceHash" AS hash, h."confirmedAt" AS decided, h."transactionId"
      FROM "CreditCardDescriptionHistory" h
      JOIN visible_accounts a ON a.id = h."accountId"
      JOIN "FinancialTransaction" t ON t.id = h."transactionId"
      WHERE h."sourceHash" IN (SELECT hash FROM requested)
        AND (t."fromAccountId" = a.id OR t."toAccountId" = a.id)
        AND h."invoiceId" = t."creditCardInvoiceId" AND h.amount = t.amount AND h.date = t.date
        AND h."installmentNumber" IS NOT DISTINCT FROM t."installmentNumber"
        AND h."totalInstallments" IS NOT DISTINCT FROM t."totalInstallments"

      UNION ALL

      SELECT cash_reconciliation_description_hash(i.description), g."createdAt", link."transactionId"
      FROM "BankStatementItem" i
      JOIN visible_accounts a ON a.id = i."accountId"
      JOIN "BankReconciliationGroup" g ON g.id = i."activeGroupId" AND g.status = 'CONFIRMED'
      JOIN "BankReconciliation" r ON r.id = g."reconciliationId" AND r."accountId" = a.id
      JOIN "BankReconciliationTransaction" link ON link."groupId" = g.id AND link."accountId" = a.id AND link.active
      JOIN "FinancialTransaction" t ON t.id = link."transactionId" AND (t."fromAccountId" = a.id OR t."toAccountId" = a.id)
      WHERE i."activeGroupId" IS NOT NULL AND i."ignoredAt" IS NULL
        AND cash_reconciliation_description_hash(i.description) IN (SELECT hash FROM requested)
        AND NOT EXISTS (SELECT FROM "BankReconciliationGroupItem" other WHERE other."groupId" = g.id AND other."itemId" <> i.id)
        AND NOT EXISTS (SELECT FROM "BankReconciliationTransaction" other WHERE other."groupId" = g.id AND other.id <> link.id)
    ), latest AS (
      SELECT DISTINCT ON (ev.hash) ev.hash, btrim(t.description) AS description
      FROM evidence ev
      JOIN "FinancialTransaction" t ON t.id = ev."transactionId" AND t."companyId" = ${companyId}
      WHERE t."entryKind" = 'NORMAL' AND t."archivedAt" IS NULL AND t.status <> 'CANCELED'
        AND NOT t."isExternalCreditCardSettlement" AND btrim(t.description) <> ''
        AND (t."fromAccountId" IS NULL OR t."fromAccountId" IN (SELECT id FROM visible_accounts))
        AND (t."toAccountId" IS NULL OR t."toAccountId" IN (SELECT id FROM visible_accounts))
      -- An undated legacy decision can fill a gap but cannot supersede a known confirmation.
      ORDER BY ev.hash, ev.decided DESC NULLS LAST, t.id DESC
    )
    SELECT requested.source, latest.description FROM requested JOIN latest USING (hash)
  `;
  return new Map(rows.map(row => [row.source, row.description]));
}

type ExpenseCategoryFrequency = {
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  categoryIcon: string;
  descriptionFrequency: number;
};

// Count actual Cash expenses for the full suggested name, including manually entered
// transactions. Distinct labels in one statement must not multiply the votes.
export async function loadExpenseCategoriesByDescription({
  companyId, userId, descriptions, existingTx
}: Omit<DescriptionSuggestionRequest, 'sourceDescriptions'> & { descriptions: string[] }) {
  const choices = new Map<string, ExpenseCategoryFrequency>();
  if (!descriptions.length) return choices;
  const rows = await (existingTx ?? prisma).$queryRaw<Array<ExpenseCategoryFrequency & { description: string }>>`
    WITH requested AS (
      SELECT label, lower(btrim(label)) AS name FROM unnest(${descriptions}::text[]) AS inputs(label)
    ), visible AS (${visibleAccounts(companyId, userId)}), counts AS (
      SELECT lower(btrim(t.description)) AS name, t."categoryId", count(*)::int AS uses,
             max(t.date) AS latest, max(t.id) AS last_id
      FROM "FinancialTransaction" t
      JOIN visible a ON a.id = t."fromAccountId"
      JOIN "FinancialCategory" c ON c.id = t."categoryId" AND c."companyId" = t."companyId" AND c.type = 'EXPENSE'
      WHERE t."companyId" = ${companyId} AND t.type = 'EXPENSE' AND t."entryKind" = 'NORMAL'
        AND t."archivedAt" IS NULL AND t.status <> 'CANCELED' AND NOT t."isExternalCreditCardSettlement"
        AND (t."toAccountId" IS NULL OR t."toAccountId" IN (SELECT id FROM visible))
        AND lower(btrim(t.description)) IN (SELECT name FROM requested WHERE name <> '')
      GROUP BY lower(btrim(t.description)), t."categoryId"
    ), preferred AS (
      SELECT DISTINCT ON (name) name, "categoryId", uses
      FROM counts ORDER BY name, uses DESC, latest DESC, last_id DESC
    )
    SELECT r.label AS description, c.id AS "categoryId", c.name AS "categoryName",
           c.color AS "categoryColor", c.icon AS "categoryIcon", p.uses AS "descriptionFrequency"
    FROM requested r JOIN preferred p USING (name) JOIN "FinancialCategory" c ON c.id = p."categoryId"
  `;
  for (const { description, ...choice } of rows) choices.set(description, choice);
  return choices;
}

// Only one-to-one confirmations are examples. Read the current transaction so an edit,
// undo or revoked account grant takes effect without retaining a second copy of history.
export async function openFinanceSuggestion(companyId: number, userId: number, itemId: number) {
  const rows = await prisma.$queryRaw<Array<{ description: string; categoryId: number; votes: number; total: number }>>`
    WITH visible AS (${visibleAccounts(companyId, userId)}), target AS (
      SELECT src.amount, s.*, cash_reconciliation_description_hash(src.description) AS label,
             cash_reconciliation_description_hash(s."descriptionRaw") AS raw
      FROM "BankStatementItem" src
      JOIN visible v ON v.id = src."accountId"
      JOIN "CashOpenFinanceMovement" s ON s."itemId" = src.id
      WHERE src.id = ${itemId}
    ), candidates AS (
      SELECT btrim(t.description) AS description, c.id AS category, g."createdAt" AS decided, t.id,
        (CASE WHEN cash_reconciliation_description_hash(i.description) IN (s.label, s.raw) THEN 4
              WHEN cash_reconciliation_description_hash(o."descriptionRaw") IN (s.label, s.raw) THEN 3 ELSE 0 END
         + CASE WHEN s.merchant = o.merchant AND btrim(s.merchant) <> '' THEN 2 ELSE 0 END
         + CASE WHEN s."categoryId" = o."categoryId" OR (s."categoryId" IS NULL AND s.category = o.category) THEN 1 ELSE 0 END) AS score
      FROM target s
      JOIN "BankStatementItem" i ON i.id <> s."itemId" AND sign(i.amount) = sign(s.amount)
      JOIN visible v ON v.id = i."accountId"
      LEFT JOIN "CashOpenFinanceMovement" o ON o."itemId" = i.id
      JOIN "BankReconciliationGroup" g ON g.id = i."activeGroupId" AND g.status = 'CONFIRMED'
      JOIN "BankReconciliation" r ON r.id = g."reconciliationId" AND r."accountId" = i."accountId"
      JOIN "BankReconciliationTransaction" l ON l."groupId" = g.id AND l."accountId" = i."accountId" AND l.active
      JOIN "FinancialTransaction" t ON t.id = l."transactionId" AND t."companyId" = ${companyId}
      JOIN "FinancialCategory" c ON c.id = t."categoryId" AND c."companyId" = t."companyId" AND c.type = t.type
      WHERE i."ignoredAt" IS NULL AND t.status = 'COMPLETED' AND t."entryKind" = 'NORMAL' AND t."archivedAt" IS NULL
        AND NOT t."isExternalCreditCardSettlement" AND btrim(t.description) <> ''
        AND ((i.amount < 0 AND t.type = 'EXPENSE' AND t."fromAccountId" = v.id)
          OR (i.amount > 0 AND t.type = 'INCOME' AND t."toAccountId" = v.id))
        AND (t."fromAccountId" IS NULL OR t."fromAccountId" IN (SELECT id FROM visible))
        AND (t."toAccountId" IS NULL OR t."toAccountId" IN (SELECT id FROM visible))
        AND NOT EXISTS (SELECT FROM "BankReconciliationGroupItem" other WHERE other."groupId" = g.id AND other."itemId" <> i.id)
        AND NOT EXISTS (SELECT FROM "BankReconciliationTransaction" other WHERE other."groupId" = g.id AND other.id <> l.id)
    ), ranked AS (
      SELECT *, count(*) OVER (PARTITION BY score, category)::int AS votes, count(*) OVER (PARTITION BY score)::int AS total
      FROM candidates WHERE score >= 2
    )
    SELECT description, category AS "categoryId", votes, total FROM ranked
    ORDER BY score DESC, votes DESC, decided DESC, id DESC LIMIT 1
  `;
  const choice = rows[0];
  if (!choice) return null;
  if (choice.votes * 2 <= choice.total) return { suggestedDescription: null, suggestedCategoryId: null, suggestionCount: 0 };
  return { suggestedDescription: choice.description, suggestedCategoryId: choice.categoryId, suggestionCount: choice.votes };
}
