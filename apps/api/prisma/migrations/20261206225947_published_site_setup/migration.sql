-- CreateTable
CREATE TABLE "PublishedSiteSetup" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "setup" JSONB NOT NULL,
    "publishedAt" DATETIME NOT NULL,
    "publishedBy" TEXT NOT NULL,
    CONSTRAINT "PublishedSiteSetup_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PublishedSiteSetup_siteId_key" ON "PublishedSiteSetup"("siteId");
