ALTER TYPE "FinancialTransactionImportSourceType" ADD VALUE IF NOT EXISTS 'OPEN_FINANCE';

ALTER TABLE "FinancialAccount" ADD COLUMN "creditCardPaymentAccountId" INTEGER;
ALTER TABLE "FinancialAccount" ADD CONSTRAINT "FinancialAccount_creditCardPaymentAccountId_fkey"
  FOREIGN KEY ("creditCardPaymentAccountId") REFERENCES "FinancialAccount"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "FinancialAccount_creditCardPaymentAccountId_idx"
  ON "FinancialAccount"("creditCardPaymentAccountId");

ALTER TABLE "CreditCardReconciliationSession"
  ADD COLUMN "openFinanceAccountKey" CHAR(64),
  ADD COLUMN "openFinanceBillKey" CHAR(64);
CREATE UNIQUE INDEX "CreditCardReconciliationSession_openFinanceBillKey_key"
  ON "CreditCardReconciliationSession"("openFinanceBillKey");

ALTER TABLE "CreditCardDescriptionHistory" ADD COLUMN "openFinance" JSONB;
ALTER TABLE "FinancialTransaction" ADD COLUMN "openFinanceCardMovementKey" CHAR(64);
CREATE UNIQUE INDEX "FinancialTransaction_openFinanceCardMovementKey_key"
  ON "FinancialTransaction"("openFinanceCardMovementKey");
