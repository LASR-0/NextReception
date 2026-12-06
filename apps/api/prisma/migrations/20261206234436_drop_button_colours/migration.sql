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
    CONSTRAINT "Button_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Button" ("defaultVisitMinutes", "deliveryDirections", "description", "hostScope", "iconPreset", "id", "internalName", "isActive", "label", "position", "returningVisitors", "siteId", "thanksBody", "thanksHeader", "type") SELECT "defaultVisitMinutes", "deliveryDirections", "description", "hostScope", "iconPreset", "id", "internalName", "isActive", "label", "position", "returningVisitors", "siteId", "thanksBody", "thanksHeader", "type" FROM "Button";
DROP TABLE "Button";
ALTER TABLE "new_Button" RENAME TO "Button";
CREATE INDEX "Button_siteId_idx" ON "Button"("siteId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
