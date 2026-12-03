-- CreateTable
CREATE TABLE "Button" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "internalName" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "iconPreset" TEXT,
    "colours" JSONB NOT NULL,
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

-- CreateTable
CREATE TABLE "ButtonField" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "buttonId" INTEGER NOT NULL,
    "fieldType" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "placeholder" TEXT,
    "required" BOOLEAN NOT NULL,
    "options" JSONB,
    CONSTRAINT "ButtonField_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Button_siteId_idx" ON "Button"("siteId");

-- CreateIndex
CREATE INDEX "ButtonField_buttonId_idx" ON "ButtonField"("buttonId");
