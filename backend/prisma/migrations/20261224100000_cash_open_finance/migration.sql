-- CreateTable
CREATE TABLE "CashOpenFinanceLink" (
    "id" SERIAL NOT NULL,
    "accountId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "companyId" INTEGER NOT NULL,
    "remoteAccountId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "bankCode" TEXT,
    "bankName" TEXT NOT NULL,
    "maskedNumber" TEXT,
    "accountSignature" TEXT NOT NULL,
    "lastBalance" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashOpenFinanceLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashOpenFinanceMovement" (
    "itemId" INTEGER NOT NULL,
    "descriptionRaw" TEXT,
    "categoryId" TEXT,
    "category" TEXT,
    "merchant" TEXT,
    "operationType" TEXT,

    CONSTRAINT "CashOpenFinanceMovement_pkey" PRIMARY KEY ("itemId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CashOpenFinanceLink_accountId_key" ON "CashOpenFinanceLink"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CashOpenFinanceLink_remoteAccountId_key" ON "CashOpenFinanceLink"("remoteAccountId");

-- CreateIndex
CREATE INDEX "CashOpenFinanceLink_userId_companyId_idx" ON "CashOpenFinanceLink"("userId", "companyId");

-- AddForeignKey
ALTER TABLE "CashOpenFinanceLink" ADD CONSTRAINT "CashOpenFinanceLink_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashOpenFinanceLink" ADD CONSTRAINT "CashOpenFinanceLink_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "UserCompany"("userId", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashOpenFinanceMovement" ADD CONSTRAINT "CashOpenFinanceMovement_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "BankStatementItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
