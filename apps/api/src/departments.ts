import type {
  SiteDepartment,
  SiteDepartmentList,
} from "@nextreception/contract";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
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
  if (site === null) {
    throw new HttpError("not_found", "There's no site with that id.");
  }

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
