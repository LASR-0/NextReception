-- CreateTable
CREATE TABLE "Image" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "kind" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "data" BLOB NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Button" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "internalName" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "iconPreset" TEXT,
    "position" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL,
    "hostScope" TEXT,
    "defaultVisitMinutes" INTEGER,
    "thanksHeader" TEXT NOT NULL,
    "thanksBody" TEXT NOT NULL,
    "returningVisitors" BOOLEAN NOT NULL,
    "deliveryDirections" TEXT,
    "directionsImageId" INTEGER,
    CONSTRAINT "Button_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Button_directionsImageId_fkey" FOREIGN KEY ("directionsImageId") REFERENCES "Image" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Button" ("defaultVisitMinutes", "deliveryDirections", "description", "hostScope", "iconPreset", "id", "internalName", "isActive", "label", "position", "returningVisitors", "siteId", "thanksBody", "thanksHeader", "type") SELECT "defaultVisitMinutes", "deliveryDirections", "description", "hostScope", "iconPreset", "id", "internalName", "isActive", "label", "position", "returningVisitors", "siteId", "thanksBody", "thanksHeader", "type" FROM "Button";
DROP TABLE "Button";
ALTER TABLE "new_Button" RENAME TO "Button";
CREATE INDEX "Button_siteId_idx" ON "Button"("siteId");
CREATE TABLE "new_DeliveryCompany" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "buttonId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "routing" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL,
    "logoImageId" INTEGER,
    CONSTRAINT "DeliveryCompany_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeliveryCompany_logoImageId_fkey" FOREIGN KEY ("logoImageId") REFERENCES "Image" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_DeliveryCompany" ("buttonId", "id", "isActive", "name", "position", "routing") SELECT "buttonId", "id", "isActive", "name", "position", "routing" FROM "DeliveryCompany";
DROP TABLE "DeliveryCompany";
ALTER TABLE "new_DeliveryCompany" RENAME TO "DeliveryCompany";
CREATE INDEX "DeliveryCompany_buttonId_idx" ON "DeliveryCompany"("buttonId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Image_createdAt_idx" ON "Image"("createdAt");
