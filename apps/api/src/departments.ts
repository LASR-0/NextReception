import type {
  SiteDepartment,
  SiteDepartmentList,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import { type Problem, refusal } from "./parse-body.js";
import { byName, personSummarySelect, toPersonSummary } from "./people.js";

// A site's departments and who answers for each (brief 2, E). Departments
// come from HRT; at each site a department's contacts are its own list if
// one is set (DepartmentContact), or else its HRT managers. Anyone can be a
// contact (D49), and someone HRT has made inactive stays listed, flagged.

// Every active department, in tree order, with its contacts at this site
// and whether it's hidden there (D48). A department whose parent isn't
// active is listed at the top.
export async function listSiteDepartments(
  db: Database,
  siteId: number,
): Promise<SiteDepartmentList> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true },
  });
  if (site === null) throw noSite();

  const rows = await db.department.findMany({
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      parentId: true,
      managers: { select: { person: { select: personSummarySelect } } },
      contacts: {
        where: { siteId },
        select: { person: { select: personSummarySelect } },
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
    const custom = row.contacts.map(({ person }) => toPersonSummary(person));
    const managers = row.managers.map(({ person }) => toPersonSummary(person));
    departments.push({
      id: row.id,
      name: row.name,
      parentId,
      depth,
      hidden: row.hiddenAt.length > 0,
      contactSource: custom.length > 0 ? "CUSTOM" : "HRT_MANAGERS",
      contacts: (custom.length > 0 ? custom : managers).sort(byName),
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

// Sets a department's contacts at a site (brief 2, E2), replacing its
// contacts there and so its HRT managers; other sites keep theirs. Anyone
// HRT lists can be a contact (D49), but someone it has made inactive only
// stays if already listed. Saving the same people changes nothing and
// records nothing.
export async function setDepartmentContacts(
  db: Database,
  siteId: number,
  departmentId: number,
  personIds: readonly number[],
  actor: string,
): Promise<SiteDepartment> {
  await db.$transaction(async (tx) => {
    const { site, department } = await siteAndDepartment(
      tx,
      siteId,
      departmentId,
    );
    const current = await tx.departmentContact.findMany({
      where: { siteId, departmentId },
      select: { id: true, personId: true },
    });
    const listed = new Set(current.map((c) => c.personId));
    const people = await tx.person.findMany({
      where: { id: { in: [...personIds] } },
      select: { id: true, isActive: true },
    });
    const activeById = new Map(people.map((p) => [p.id, p.isActive]));

    const problems: Problem[] = [];
    personIds.forEach((personId, i) => {
      const active = activeById.get(personId);
      if (active === undefined) {
        problems.push({
          path: `personIds[${String(i)}]`,
          rule: "person_not_found",
          sentence: "There's no one with that id in HRT's people.",
        });
      } else if (!active && !listed.has(personId)) {
        problems.push({
          path: `personIds[${String(i)}]`,
          rule: "person_inactive",
          sentence:
            "This person is no longer active in HRT, so they can't be added.",
        });
      }
    });
    if (problems.length > 0) throw refusal(problems);

    const wanted = new Set(personIds);
    const added = personIds.filter((personId) => !listed.has(personId));
    const removed = current.filter((c) => !wanted.has(c.personId));
    if (added.length === 0 && removed.length === 0) return;

    await tx.departmentContact.deleteMany({
      where: { id: { in: removed.map((c) => c.id) } },
    });
    await tx.departmentContact.createMany({
      data: added.map((personId) => ({ siteId, departmentId, personId })),
    });
    await recordAudit(tx, {
      actor,
      action: "contacts.saved",
      entity: "Department",
      entityId: departmentId,
      summary: `Contacts for "${department.name}" at site "${site.displayName}" saved`,
      details: {
        siteId,
        contacts: personIds.length,
        added: added.length,
        removed: removed.length,
      },
    });
  });
  return siteDepartment(db, siteId, departmentId);
}

// Removes a department's contacts at a site, so its HRT managers are
// emailed there again (brief 2, E2). With none to remove, it changes
// nothing and records nothing.
export async function resetDepartmentContacts(
  db: Database,
  siteId: number,
  departmentId: number,
  actor: string,
): Promise<SiteDepartment> {
  await db.$transaction(async (tx) => {
    const { site, department } = await siteAndDepartment(
      tx,
      siteId,
      departmentId,
    );
    const { count } = await tx.departmentContact.deleteMany({
      where: { siteId, departmentId },
    });
    if (count === 0) return;
    await recordAudit(tx, {
      actor,
      action: "contacts.reset",
      entity: "Department",
      entityId: departmentId,
      summary: `Contacts for "${department.name}" at site "${site.displayName}" reset to its HRT managers`,
      details: { siteId, removed: count },
    });
  });
  return siteDepartment(db, siteId, departmentId);
}

// Hides a department on a site's kiosk, or shows it again (brief 2, E3;
// D48). The dashboard still lists it, contacts and all. Hiding a hidden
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
