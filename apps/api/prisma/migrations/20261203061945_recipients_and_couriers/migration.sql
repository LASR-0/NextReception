-- CreateTable
CREATE TABLE "ButtonRecipient" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "buttonId" INTEGER NOT NULL,
    "personId" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    CONSTRAINT "ButtonRecipient_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ButtonRecipient_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeliveryCompany" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "buttonId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "routing" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL,
    CONSTRAINT "DeliveryCompany_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ButtonRecipient_personId_idx" ON "ButtonRecipient"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "ButtonRecipient_buttonId_personId_role_key" ON "ButtonRecipient"("buttonId", "personId", "role");

-- CreateIndex
CREATE INDEX "DeliveryCompany_buttonId_idx" ON "DeliveryCompany"("buttonId");
