BEGIN;

-- CreateTable
CREATE TABLE "CashOpenFinanceConnection" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "companyId" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashOpenFinanceConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CashOpenFinanceConnection_userId_companyId_itemId_key" ON "CashOpenFinanceConnection"("userId", "companyId", "itemId");

-- AddForeignKey
ALTER TABLE "CashOpenFinanceConnection" ADD CONSTRAINT "CashOpenFinanceConnection_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "UserCompany"("userId", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve every existing link, including multiple accounts from a single item.
LOCK TABLE "CashOpenFinanceLink" IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO "CashOpenFinanceConnection" ("userId", "companyId", "itemId", "bankName", "createdAt")
SELECT "userId", "companyId", "itemId", MIN("bankName"), MIN("createdAt")
FROM "CashOpenFinanceLink"
GROUP BY "userId", "companyId", "itemId";

ALTER TABLE "CashOpenFinanceLink" ADD CONSTRAINT "CashOpenFinanceLink_userId_companyId_itemId_fkey" FOREIGN KEY ("userId", "companyId", "itemId") REFERENCES "CashOpenFinanceConnection"("userId", "companyId", "itemId") ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT;
