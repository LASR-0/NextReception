-- AlterTable
ALTER TABLE "Site" ADD COLUMN "workdayEndsAt" TEXT;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ButtonField" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "buttonId" INTEGER NOT NULL,
    "fieldType" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "placeholder" TEXT,
    "required" BOOLEAN NOT NULL,
    "options" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "ButtonField_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_ButtonField" ("buttonId", "fieldType", "id", "options", "placeholder", "position", "required", "title") SELECT "buttonId", "fieldType", "id", "options", "placeholder", "position", "required", "title" FROM "ButtonField";
DROP TABLE "ButtonField";
ALTER TABLE "new_ButtonField" RENAME TO "ButtonField";
CREATE INDEX "ButtonField_buttonId_idx" ON "ButtonField"("buttonId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
