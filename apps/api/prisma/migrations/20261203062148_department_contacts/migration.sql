-- CreateTable
CREATE TABLE "DepartmentContact" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "departmentId" INTEGER NOT NULL,
    "personId" INTEGER NOT NULL,
    CONSTRAINT "DepartmentContact_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DepartmentContact_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DepartmentContact_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SiteHiddenDepartment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "departmentId" INTEGER NOT NULL,
    CONSTRAINT "SiteHiddenDepartment_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SiteHiddenDepartment_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "DepartmentContact_departmentId_idx" ON "DepartmentContact"("departmentId");

-- CreateIndex
CREATE INDEX "DepartmentContact_personId_idx" ON "DepartmentContact"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "DepartmentContact_siteId_departmentId_personId_key" ON "DepartmentContact"("siteId", "departmentId", "personId");

-- CreateIndex
CREATE INDEX "SiteHiddenDepartment_departmentId_idx" ON "SiteHiddenDepartment"("departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "SiteHiddenDepartment_siteId_departmentId_key" ON "SiteHiddenDepartment"("siteId", "departmentId");
