-- D85: a recipient is a person, a department's managers or a job title. Every
-- recipient so far is a person, which the default makes them.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ButtonRecipient" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "buttonId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PERSON',
    "personId" INTEGER,
    "departmentId" INTEGER,
    "jobTitle" TEXT,
    "role" TEXT NOT NULL,
    CONSTRAINT "ButtonRecipient_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ButtonRecipient_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ButtonRecipient_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_ButtonRecipient" ("buttonId", "id", "personId", "role") SELECT "buttonId", "id", "personId", "role" FROM "ButtonRecipient";
DROP TABLE "ButtonRecipient";
ALTER TABLE "new_ButtonRecipient" RENAME TO "ButtonRecipient";
CREATE INDEX "ButtonRecipient_personId_idx" ON "ButtonRecipient"("personId");
CREATE INDEX "ButtonRecipient_departmentId_idx" ON "ButtonRecipient"("departmentId");
CREATE UNIQUE INDEX "ButtonRecipient_buttonId_personId_role_key" ON "ButtonRecipient"("buttonId", "personId", "role");
CREATE UNIQUE INDEX "ButtonRecipient_buttonId_departmentId_role_key" ON "ButtonRecipient"("buttonId", "departmentId", "role");
CREATE UNIQUE INDEX "ButtonRecipient_buttonId_jobTitle_role_key" ON "ButtonRecipient"("buttonId", "jobTitle", "role");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
