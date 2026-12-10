import type {
  SiteDepartment,
  SiteDepartmentList,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import { byName, personSummarySelect, toPersonSummary } from "./people.js";

// A site's departments and who answers for each (brief 2, E). Departments
// come from HRT, and so do the people who answer for them: their managers
// based at the site, all of them (D84, D86). A department with no active
// manager at the site is left off its kiosk until HRT names one; someone
// HRT has made inactive stays listed, flagged.

// Every active department, in tree order, with its HRT managers and whether
// it's on this site's kiosk: hidden there (D48), or with no active manager
// based at the site.
// A department whose parent isn't active is listed at the top.
export async function listSiteDepartments(
  db: Database,
  siteId: number,
): Promise<SiteDepartmentList> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, locationId: true },
  });
  if (site === null) throw noSite();

  const rows = await db.department.findMany({
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      parentId: true,
      managers: {
        select: {
          person: { select: { ...personSummarySelect, locationId: true } },
        },
      },
      hiddenAt: { where: { siteId }, select: { id: true } },
    },
  });

  const listed = new Set(rows.map((row) => row.id));
  const under = new Map<number | null, typeof rows>();
  for (const row of rows) {
    const parent =
      row.parentId !== null && listed.has(row.parentId) ? row.parentId : null;
    under.set(parent, [...(under.get(parent) ?? []), row]);
  }
  const byDepartmentName = (
    a: (typeof rows)[number],
    b: (typeof rows)[number],
  ) => a.name.localeCompare(b.name, "en-AU") || a.id - b.id;

  const departments: SiteDepartment[] = [];
  const seen = new Set<number>();
  const visit = (
    row: (typeof rows)[number],
    parentId: number | null,
    depth: number,
  ) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    const managers = row.managers
      .map(({ person }) => toPersonSummary(person))
      .sort(byName);
    const hidden = row.hiddenAt.length > 0;
    const hasHrtManager = managers.some((manager) => manager.isActive);
    const hasManagerAtSite = row.managers.some(
      ({ person }) => person.isActive && person.locationId === site.locationId,
    );
    departments.push({
      id: row.id,
      name: row.name,
      parentId,
      depth,
      hidden,
      managers,
      hasHrtManager,
      hasManagerAtSite,
      onKiosk: hasManagerAtSite && !hidden,
    });
    for (const child of [...(under.get(row.id) ?? [])].sort(byDepartmentName)) {
      visit(child, row.id, depth + 1);
    }
  };
  for (const root of [...(under.get(null) ?? [])].sort(byDepartmentName)) {
    visit(root, null, 0);
  }
  // Departments in a loop of parents (which HRT shouldn't allow) never reach
  // the top; they're listed there rather than lost.
  for (const row of [...rows].sort(byDepartmentName)) visit(row, null, 0);

  return { departments };
}

const noSite = () =>
  new HttpError("not_found", "There's no site with that id.");
const noDepartment = () =>
  new HttpError("not_found", "There's no active department with that id.");

// One department as the list gives it.
async function siteDepartment(
  db: Database,
  siteId: number,
  departmentId: number,
): Promise<SiteDepartment> {
  const { departments } = await listSiteDepartments(db, siteId);
  const department = departments.find((d) => d.id === departmentId);
  if (department === undefined) throw noDepartment();
  return department;
}

// The site and the active department a change is about, or a 404.
async function siteAndDepartment(
  tx: Prisma.TransactionClient,
  siteId: number,
  departmentId: number,
) {
  const site = await tx.site.findUnique({
    where: { id: siteId },
    select: { displayName: true },
  });
  if (site === null) throw noSite();
  const department = await tx.department.findUnique({
    where: { id: departmentId },
    select: { name: true, isActive: true },
  });
  if (!department?.isActive) throw noDepartment();
  return { site, department };
}

// Hides a department on a site's kiosk, or shows it again (brief 2, E3;
// D48). The dashboard still lists it. Hiding a hidden
// department, or showing a shown one, changes nothing and records nothing.
export async function setDepartmentHidden(
  db: Database,
  siteId: number,
  departmentId: number,
  hidden: boolean,
  actor: string,
): Promise<SiteDepartment> {
  await db.$transaction(async (tx) => {
    const { site, department } = await siteAndDepartment(
      tx,
      siteId,
      departmentId,
    );
    const where = { siteId_departmentId: { siteId, departmentId } };
    const current = await tx.siteHiddenDepartment.findUnique({ where });
    if ((current !== null) === hidden) return;
    if (hidden) {
      await tx.siteHiddenDepartment.create({ data: { siteId, departmentId } });
    } else {
      await tx.siteHiddenDepartment.delete({ where });
    }
    await recordAudit(tx, {
      actor,
      action: hidden ? "department.hidden" : "department.shown",
      entity: "Department",
      entityId: departmentId,
      summary: `Department "${department.name}" ${hidden ? "hidden on" : "shown on"} the kiosk at site "${site.displayName}"`,
      details: { siteId },
    });
  });
  return siteDepartment(db, siteId, departmentId);
}
