import type { SiteSetup } from "@nextreception/contract";
import type { Config } from "./config.js";
import type { DatabaseClient } from "./db.js";
import type { StaffMember } from "./identity.js";
import { publishedSetup } from "./publish.js";

// Who sees which visits (brief 3, F2; D69), and who can act on them (sign
// them out now; claim them and change their window in brief 4).
//
// | Who                                  | Sees                    | Acts on                 |
// | Admins (ADMIN_EMAILS)                | every visit             | every visit             |
// | Wardens, super users                 | every visit at their    | every visit at their    |
// |                                      | HRT location's site     | site                    |
// | On the receiving end of a site's     | every visit at the site | only the visits they're |
// | notifications                        | (its whole history)     | responsible for         |
// | Responsible for a visit              | that visit, at any site | that visit              |
//
// Nobody else sees any visit. Someone is on the receiving end of a site's
// notifications when the site's published setup (D59) names them: an
// active button's recipients and fallback group, a department's contacts,
// or, for a department with no contacts, its HRT managers based at the
// site's location; and anyone down their backup chains.
//
// Until brief 4 records who was actually notified, someone is responsible
// for a visit when the visit and its site's published setup name them: the
// host picked (or a parcel's recipient), the department picked's contacts
// at the site (else its HRT managers, wherever they're based), the
// button's recipients and fallback group, and anyone down their backup
// chains. Staff are matched to HRT's people by email: the dashboard's
// override, else HRT's rule, as everywhere else. Anyone who can see a visit
// sees its photo (D69).

// The parts of a visit that decide who sees it.
export interface VisitForAccess {
  siteId: number;
  buttonId: number | null;
  hostPersonId: number | null;
  hostDepartmentId: number | null;
}

export interface VisitPermissions {
  canSee: boolean;
  canAct: boolean;
}

export interface VisitAccess {
  // Whether they see every visit at the site (a role, or receiving there).
  seesAllAt(siteId: number): boolean;
  // What they may do with one visit.
  permissionsFor(visit: VisitForAccess): VisitPermissions;
}

const nameKey = (name: string) => name.toLocaleLowerCase("en-AU");

// What the rules read about HRT's people and departments, once per request.
interface Directory {
  // Active people by their email, lowercased.
  byEmail: Map<string, number[]>;
  backupOf: Map<number, number | null>;
  locationOf: Map<number, number>;
  departments: Map<
    number,
    { name: string; isActive: boolean; managers: number[] }
  >;
}

async function loadDirectory(client: DatabaseClient): Promise<Directory> {
  const people = await client.person.findMany({
    select: {
      id: true,
      isActive: true,
      derivedEmail: true,
      emailOverride: true,
      backupPersonId: true,
      locationId: true,
    },
  });
  const byEmail = new Map<string, number[]>();
  for (const person of people) {
    if (!person.isActive) continue;
    const email = (person.emailOverride ?? person.derivedEmail).toLowerCase();
    byEmail.set(email, [...(byEmail.get(email) ?? []), person.id]);
  }
  const departments = await client.department.findMany({
    select: {
      id: true,
      name: true,
      isActive: true,
      managers: { select: { personId: true } },
    },
  });
  return {
    byEmail,
    backupOf: new Map(people.map((p) => [p.id, p.backupPersonId])),
    locationOf: new Map(people.map((p) => [p.id, p.locationId])),
    departments: new Map(
      departments.map((d) => [
        d.id,
        {
          name: d.name,
          isActive: d.isActive,
          managers: d.managers.map((m) => m.personId),
        },
      ]),
    ),
  };
}

// The people named, and everyone down their backup chains (a chain that
// loops ends where it started).
function withBackups(directory: Directory, ids: Iterable<number>): Set<number> {
  const found = new Set<number>();
  const queue = [...ids];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (found.has(id)) continue;
    found.add(id);
    const backup = directory.backupOf.get(id);
    if (backup !== null && backup !== undefined) queue.push(backup);
  }
  return found;
}

const peopleNamed = (directory: Directory, emails: Iterable<string>) =>
  [...emails].flatMap((email) => directory.byEmail.get(email) ?? []);

// A department's contacts in a site's published setup, by its name.
const contactsIn = (setup: SiteSetup | null, departmentName: string) =>
  setup?.departments.find((d) => nameKey(d.name) === nameKey(departmentName))
    ?.contacts ?? [];

// Everyone on the receiving end of a site's notifications.
function receiversAt(
  directory: Directory,
  site: { locationId: number },
  setup: SiteSetup,
): Set<number> {
  const named = peopleNamed(directory, [
    ...setup.buttons
      .filter((button) => button.isActive)
      .flatMap((button) => button.recipients.map((r) => r.email)),
    ...setup.departments.flatMap((d) => d.contacts),
  ]);
  // A department with no contacts, shown on the kiosk, is answered by its
  // HRT managers: here, only those based at the site's location (D69).
  const listed = new Map(setup.departments.map((d) => [nameKey(d.name), d]));
  const managers = [...directory.departments.values()]
    .filter((department) => {
      if (!department.isActive) return false;
      const entry = listed.get(nameKey(department.name));
      return (
        entry === undefined || (!entry.hidden && entry.contacts.length === 0)
      );
    })
    .flatMap((department) => department.managers)
    .filter((id) => directory.locationOf.get(id) === site.locationId);
  return withBackups(directory, [...named, ...managers]);
}

// Everyone responsible for a visit, from the visit and its site's
// published setup.
function responsibleFor(
  directory: Directory,
  visit: VisitForAccess,
  setup: SiteSetup | null,
): Set<number> {
  const named: number[] = [];
  if (visit.hostPersonId !== null) named.push(visit.hostPersonId);
  if (visit.hostDepartmentId !== null) {
    const department = directory.departments.get(visit.hostDepartmentId);
    if (department !== undefined) {
      const contacts = contactsIn(setup, department.name);
      named.push(
        ...(contacts.length > 0
          ? peopleNamed(directory, contacts)
          : department.managers),
      );
    }
  }
  const button =
    visit.buttonId === null
      ? undefined
      : setup?.buttons.find((b) => b.id === visit.buttonId);
  named.push(
    ...peopleNamed(directory, button?.recipients.map((r) => r.email) ?? []),
  );
  return withBackups(directory, named);
}

// A staff member's access to visits, worked out once for a request.
export async function visitAccess(
  client: DatabaseClient,
  staff: Pick<StaffMember, "email" | "isAdmin">,
  config: Pick<Config, "wardenEmails" | "superUserEmails">,
): Promise<VisitAccess> {
  if (staff.isAdmin) {
    return {
      seesAllAt: () => true,
      permissionsFor: () => ({ canSee: true, canAct: true }),
    };
  }

  const directory = await loadDirectory(client);
  const me = new Set(directory.byEmail.get(staff.email) ?? []);
  const sites = await client.site.findMany({
    select: { id: true, locationId: true },
  });

  // Wardens and super users: every visit at their HRT location's site.
  const hasRole =
    config.wardenEmails.has(staff.email) ||
    config.superUserEmails.has(staff.email);
  const myLocations = new Set(
    [...me].map((id) => directory.locationOf.get(id)),
  );
  const managed = new Set(
    hasRole
      ? sites.filter((s) => myLocations.has(s.locationId)).map((s) => s.id)
      : [],
  );

  const setups = new Map<number, SiteSetup | null>();
  for (const site of sites) {
    setups.set(site.id, (await publishedSetup(client, site.id))?.setup ?? null);
  }
  const receiving = new Set(
    sites
      .filter((site) => {
        const setup = setups.get(site.id);
        if (setup === null || setup === undefined) return false;
        const receivers = receiversAt(directory, site, setup);
        return [...me].some((id) => receivers.has(id));
      })
      .map((site) => site.id),
  );

  return {
    seesAllAt: (siteId) => managed.has(siteId) || receiving.has(siteId),
    permissionsFor: (visit) => {
      if (managed.has(visit.siteId)) {
        return { canSee: true, canAct: true };
      }
      const responsible = responsibleFor(
        directory,
        visit,
        setups.get(visit.siteId) ?? null,
      );
      const isResponsible = [...me].some((id) => responsible.has(id));
      return {
        canSee: isResponsible || receiving.has(visit.siteId),
        canAct: isResponsible,
      };
    },
  };
}
