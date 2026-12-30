-- AlterTable
ALTER TABLE "MiddlemanDeals" ADD COLUMN "payoutAccount" TEXT;

-- CreateTable
CREATE TABLE "MiddlemanTransfers" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "dealId" INTEGER,
    "adminId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "baselineAt" DATETIME,
    "startedAt" DATETIME,
    "fingerprint" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "MiddlemanTransfers_fingerprint_key" ON "MiddlemanTransfers"("fingerprint");

-- CreateIndex
CREATE INDEX "MiddlemanTransfers_state_idx" ON "MiddlemanTransfers"("state");

