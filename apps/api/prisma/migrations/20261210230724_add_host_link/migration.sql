-- CreateTable
CREATE TABLE "HostLink" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "tokenHash" TEXT NOT NULL,
    "notificationId" INTEGER NOT NULL,
    "personId" INTEGER NOT NULL,
    "visitId" INTEGER,
    "action" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HostLink_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HostLink_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "HostLink_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "HostLink_tokenHash_key" ON "HostLink"("tokenHash");

-- CreateIndex
CREATE INDEX "HostLink_notificationId_idx" ON "HostLink"("notificationId");

-- CreateIndex
CREATE INDEX "HostLink_visitId_idx" ON "HostLink"("visitId");

-- CreateIndex
CREATE INDEX "HostLink_expiresAt_idx" ON "HostLink"("expiresAt");
