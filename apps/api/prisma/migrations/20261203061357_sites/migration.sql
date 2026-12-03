-- CreateTable
CREATE TABLE "Site" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "locationId" INTEGER NOT NULL,
    "displayName" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "endOfDaySignOut" TEXT NOT NULL,
    "signOutReminderAt" TEXT,
    "welcomeText" TEXT NOT NULL,
    "buttonScreenText" TEXT NOT NULL,
    "layout" TEXT NOT NULL,
    "startButtonLabel" TEXT NOT NULL,
    "themeMode" TEXT NOT NULL,
    "collectionNotice" TEXT NOT NULL,
    "returningVisitorDays" INTEGER NOT NULL,
    "showSignOutButton" BOOLEAN NOT NULL,
    "wakeEnabled" BOOLEAN NOT NULL,
    "idleTimeoutSeconds" INTEGER NOT NULL,
    "receptionPhone" TEXT,
    CONSTRAINT "Site_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Site_locationId_key" ON "Site"("locationId");
