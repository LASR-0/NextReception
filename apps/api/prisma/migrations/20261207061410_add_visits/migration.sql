-- CreateTable
CREATE TABLE "Visitor" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "company" TEXT,
    "phone" TEXT,
    "lastPhotoFileId" INTEGER,
    "firstVisitAt" DATETIME NOT NULL,
    "lastVisitAt" DATETIME NOT NULL,
    "deleteAfter" DATETIME NOT NULL,
    CONSTRAINT "Visitor_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Visitor_lastPhotoFileId_fkey" FOREIGN KEY ("lastPhotoFileId") REFERENCES "StoredFile" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Visit" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "buttonId" INTEGER,
    "buttonName" TEXT NOT NULL,
    "buttonLabel" TEXT NOT NULL,
    "buttonType" TEXT NOT NULL,
    "visitorName" TEXT NOT NULL,
    "visitorCompany" TEXT,
    "hostPersonId" INTEGER,
    "hostDepartmentId" INTEGER,
    "hostName" TEXT,
    "deliveryCompanyId" INTEGER,
    "courierName" TEXT,
    "photoFileId" INTEGER,
    "status" TEXT NOT NULL,
    "signedInAt" DATETIME NOT NULL,
    "signInDeviceId" INTEGER NOT NULL,
    "signInKey" TEXT NOT NULL,
    "expectedOutAt" DATETIME,
    "signedOutAt" DATETIME,
    "signOutMethod" TEXT,
    "signedOutBy" TEXT,
    "claimedByPersonId" INTEGER,
    "claimedAt" DATETIME,
    "deleteAfter" DATETIME NOT NULL,
    "visitorId" INTEGER,
    CONSTRAINT "Visit_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Visit_buttonId_fkey" FOREIGN KEY ("buttonId") REFERENCES "Button" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Visit_hostPersonId_fkey" FOREIGN KEY ("hostPersonId") REFERENCES "Person" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Visit_hostDepartmentId_fkey" FOREIGN KEY ("hostDepartmentId") REFERENCES "Department" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Visit_deliveryCompanyId_fkey" FOREIGN KEY ("deliveryCompanyId") REFERENCES "DeliveryCompany" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Visit_photoFileId_fkey" FOREIGN KEY ("photoFileId") REFERENCES "StoredFile" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Visit_signInDeviceId_fkey" FOREIGN KEY ("signInDeviceId") REFERENCES "Device" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Visit_claimedByPersonId_fkey" FOREIGN KEY ("claimedByPersonId") REFERENCES "Person" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Visit_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "Visitor" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VisitAnswer" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "visitId" INTEGER NOT NULL,
    "fieldId" INTEGER,
    "fieldType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "value" TEXT NOT NULL,
    CONSTRAINT "VisitAnswer_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "VisitAnswer_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "ButtonField" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Visitor_deleteAfter_idx" ON "Visitor"("deleteAfter");

-- CreateIndex
CREATE UNIQUE INDEX "Visitor_siteId_email_key" ON "Visitor"("siteId", "email");

-- CreateIndex
CREATE INDEX "Visit_siteId_signedInAt_idx" ON "Visit"("siteId", "signedInAt");

-- CreateIndex
CREATE INDEX "Visit_siteId_status_idx" ON "Visit"("siteId", "status");

-- CreateIndex
CREATE INDEX "Visit_deleteAfter_idx" ON "Visit"("deleteAfter");

-- CreateIndex
CREATE UNIQUE INDEX "Visit_signInDeviceId_signInKey_key" ON "Visit"("signInDeviceId", "signInKey");

-- CreateIndex
CREATE INDEX "VisitAnswer_visitId_idx" ON "VisitAnswer"("visitId");
