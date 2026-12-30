-- AlterTable
ALTER TABLE "Sales" ADD COLUMN "buyerAccount" TEXT;
ALTER TABLE "Sales" ADD COLUMN "paymentMethod" TEXT;

-- CreateTable
CREATE TABLE "MiddlemanDeals" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "saleId" INTEGER NOT NULL,
    "channelId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "automatic" BOOLEAN NOT NULL,
    "uniqueAmount" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "depositAmount" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "paymentMethod" TEXT,
    "payerName" TEXT,
    "paymentDetails" TEXT,
    "buyerAccount" TEXT,
    "sellerAccount" TEXT,
    "baselineBalance" INTEGER,
    "baselineAt" DATETIME,
    "payoutTarget" TEXT,
    "payoutBaselineAt" DATETIME,
    "payoutStartedAt" DATETIME,
    "paidAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MiddlemanDeals_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sales" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MiddlemanClaims" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "dealId" INTEGER NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MiddlemanClaims_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "MiddlemanDeals" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MiddlemanEvents" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "dealId" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "details" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MiddlemanEvents_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "MiddlemanDeals" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "MiddlemanDeals_channelId_idx" ON "MiddlemanDeals"("channelId");

-- CreateIndex
CREATE INDEX "MiddlemanDeals_state_idx" ON "MiddlemanDeals"("state");

-- CreateIndex
CREATE UNIQUE INDEX "MiddlemanClaims_fingerprint_key" ON "MiddlemanClaims"("fingerprint");

