import type { SetupRecipient, SiteSetup } from "@nextreception/contract";
import type { DatabaseClient } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { StaffMember } from "./identity.js";
import { jobTitleKey } from "./people.js";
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
// | Told of a visit someone else claimed | that visit, at any site | nothing                 |
//
// Nobody else sees any visit. Someone is on the receiving end of a site's
// notifications when the site's published setup (D59) names them (an
// active button's recipients and fallback group, each a person, a
// department's HRT managers based at the site or everyone at the site with
// a job title, D85, D86), or when they manage, in HRT, a department shown
// on its kiosk and are based at its location; and anyone down their backup
// chains.
//
// Who is responsible for a visit (brief 4, D96), in order:
//
// 1. Once someone claims it, whoever claimed it, alone.
// 2. Until then, the people told of its arrival (its ARRIVAL
//    notifications): the person picked, a department's managers or the
//    button's recipients, with anyone told in their place by a backup
//    chain or the fallback group. The same people get its reminder
//    (reminders.ts).
// 3. A visit nobody was told of, from before brief 4 or one that reached
//    nobody, keeps brief 3's derived rule: the people the visit and its
//    site's published setup name, the host picked (or a parcel's
//    recipient), the department picked's HRT managers based at the
//    visit's site (D84, D86), the button's recipients and fallback group,
//    and anyone down their backup chains.
//
// Staff are matched to HRT's people by email: the dashboard's override,
// else HRT's rule, as everywhere else. Anyone who can see a visit sees its
// photo (D69).

// The parts of a visit that decide who sees it.
export interface VisitForAccess {
  siteId: number;
  buttonId: number | null;
  hostPersonId: number | null;
  hostDepartmentId: number | null;
  claimedByPersonId: number | null;
  // The people told of its arrival: its ARRIVAL notifications.
  notifications: readonly { personId: number | null }[];
}

// What a query selects of a visit to pass it to permissionsFor.
export const accessFields = {
  siteId: true,
  buttonId: true,
  hostPersonId: true,
  hostDepartmentId: true,
  claimedByPersonId: true,
  notifications: { where: { kind: "ARRIVAL" }, select: { personId: true } },
} as const satisfies Prisma.VisitSelect;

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
  // Active people by their email, lowercased, and by their job title (as
  // jobTitleKey has it).
  byEmail: Map<string, number[]>;
  byTitle: Map<string, number[]>;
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
      title: true,
    },
  });
  const byEmail = new Map<string, number[]>();
  const byTitle = new Map<string, number[]>();
  for (const person of people) {
    if (!person.isActive) continue;
    const email = (person.emailOverride ?? person.derivedEmail).toLowerCase();
    byEmail.set(email, [...(byEmail.get(email) ?? []), person.id]);
    const title = jobTitleKey(person.title);
    byTitle.set(title, [...(byTitle.get(title) ?? []), person.id]);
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
    byTitle,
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

// The people a published button's recipients stand for (D85): a person by
// email, a department's HRT managers based at the site's location by its
// name (D86), and everyone active at the site's location with a job title.
function peopleFor(
  directory: Directory,
  site: { locationId: number },
  recipients: readonly SetupRecipient[],
): number[] {
  return recipients.flatMap((recipient) => {
    switch (recipient.kind) {
      case "PERSON":
        return directory.byEmail.get(recipient.email) ?? [];
      case "DEPARTMENT_MANAGERS":
        return [...directory.departments.values()]
          .filter((d) => nameKey(d.name) === nameKey(recipient.department))
          .flatMap((d) => d.managers)
          .filter((id) => directory.locationOf.get(id) === site.locationId);
      case "JOB_TITLE":
        return (
          directory.byTitle.get(jobTitleKey(recipient.jobTitle)) ?? []
        ).filter((id) => directory.locationOf.get(id) === site.locationId);
    }
  });
}

// Everyone on the receiving end of a site's notifications.
function receiversAt(
  directory: Directory,
  site: { locationId: number },
  setup: SiteSetup,
): Set<number> {
  const named = peopleFor(
    directory,
    site,
    setup.buttons
      .filter((button) => button.isActive)
      .flatMap((button) => button.recipients),
  );
  // A department shown on the kiosk is answered by its HRT managers (D84):
  // here, only those based at the site's location (D69).
  const hidden = new Set(
    setup.departments.filter((d) => d.hidden).map((d) => nameKey(d.name)),
  );
  const managers = [...directory.departments.values()]
    .filter(
      (department) =>
        department.isActive && !hidden.has(nameKey(department.name)),
    )
    .flatMap((department) => department.managers)
    .filter((id) => directory.locationOf.get(id) === site.locationId);
  return withBackups(directory, [...named, ...managers]);
}

// Everyone responsible for a visit (D96): its claimer, else the people
// told of it, else those its site's published setup names.
function responsibleFor(
  directory: Directory,
  visit: VisitForAccess,
  site: { locationId: number },
  setup: SiteSetup | null,
): Set<number> {
  if (visit.claimedByPersonId !== null) {
    return new Set([visit.claimedByPersonId]);
  }
  const told = visit.notifications.flatMap(({ personId }) =>
    personId === null ? [] : [personId],
  );
  if (told.length > 0) return new Set(told);

  const named: number[] = [];
  if (visit.hostPersonId !== null) named.push(visit.hostPersonId);
  if (visit.hostDepartmentId !== null) {
    // Only its managers based at the visit's site (D86).
    const department = directory.departments.get(visit.hostDepartmentId);
    named.push(
      ...(department?.managers ?? []).filter(
        (id) => directory.locationOf.get(id) === site.locationId,
      ),
    );
  }
  const button =
    visit.buttonId === null
      ? undefined
      : setup?.buttons.find((b) => b.id === visit.buttonId);
  named.push(...peopleFor(directory, site, button?.recipients ?? []));
  return withBackups(directory, named);
}

// A staff member's access to visits, worked out once for a request.
export async function visitAccess(
  client: DatabaseClient,
  staff: Pick<StaffMember, "email" | "isAdmin" | "hasSiteRole">,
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
  const locationOfSite = new Map(sites.map((s) => [s.id, s.locationId]));

  // Wardens and super users: every visit at their HRT location's site.
  const myLocations = new Set(
    [...me].map((id) => directory.locationOf.get(id)),
  );
  const managed = new Set(
    staff.hasSiteRole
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
        { locationId: locationOfSite.get(visit.siteId) ?? 0 },
        setups.get(visit.siteId) ?? null,
      );
      const isResponsible = [...me].some((id) => responsible.has(id));
      // Someone told of it still sees it once another has claimed it.
      const wasTold = visit.notifications.some(
        ({ personId }) => personId !== null && me.has(personId),
      );
      return {
        canSee: isResponsible || wasTold || receiving.has(visit.siteId),
        canAct: isResponsible,
      };
    },
  };
}
