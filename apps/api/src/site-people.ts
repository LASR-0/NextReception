import type { EmailChain, SitePeople } from "@nextreception/contract";
import type { DatabaseClient } from "./db.js";
import { byName, personSummarySelect, toPersonSummary } from "./people.js";
import {
  type RoutingPerson,
  dayIn,
  loadRoutingDirectory,
  unavailableReason,
  walkChain,
} from "./routing.js";

// The People page's reads (brief 5, D1): a site's people with what decides
// where their emails go, and who gets one person's emails now. Both come
// from routing's own directory (D88), so what they show is what an email
// would do. Nothing here is written.

const nameOf = (p: { firstName: string; lastName: string }) =>
  `${p.firstName} ${p.lastName}`;

// Null: there's no site with that id.
export async function sitePeople(
  client: DatabaseClient,
  siteId: number,
  now: Date,
): Promise<SitePeople | null> {
  const site = await client.site.findUnique({
    where: { id: siteId },
    select: { locationId: true, location: { select: { timezone: true } } },
  });
  if (site === null) return null;
  // Away periods count days in the person's own site's zone (D91), which
  // for everyone here is this location's.
  const today = dayIn(site.location.timezone, now);
  const directory = await loadRoutingDirectory(client, now);
  const rows = await client.person.findMany({
    where: { locationId: site.locationId },
    select: {
      ...personSummarySelect,
      title: true,
      derivedEmail: true,
      emailOverride: true,
      backupPersonId: true,
      backupPerson: { select: { firstName: true, lastName: true } },
      away: {
        select: { firstDay: true, lastDay: true, setVia: true, setBy: true },
      },
    },
  });
  const people = rows.map((row) => {
    const routed = directory.people.get(row.id);
    if (routed === undefined) throw new Error("A person read moments ago");
    return {
      id: row.id,
      name: nameOf(row),
      departmentName: row.department.name,
      jobTitle: row.title,
      isActive: row.isActive,
      email: row.emailOverride ?? row.derivedEmail,
      derivedEmail: row.derivedEmail,
      emailOverridden: row.emailOverride !== null,
      away: row.away === null || row.away.lastDay < today ? null : row.away,
      unavailable: unavailableReason(routed),
      backupPersonId: row.backupPersonId,
      backupName: row.backupPerson === null ? null : nameOf(row.backupPerson),
    };
  });
  return {
    siteId,
    today,
    people: people.sort(byName),
  };
}

// Null: there's no person with that id. Someone HRT has made inactive has
// a chain too: emails meant for them go down it.
export async function emailChain(
  client: DatabaseClient,
  personId: number,
  now: Date,
): Promise<EmailChain | null> {
  const directory = await loadRoutingDirectory(client, now);
  if (!directory.people.has(personId)) return null;
  const walk = walkChain(directory, personId);
  const ids = walk.steps.map((step) => step.person.id);
  const summaries = new Map(
    (
      await client.person.findMany({
        where: { id: { in: ids } },
        select: personSummarySelect,
      })
    ).map((row) => [row.id, toPersonSummary(row)]),
  );
  const summary = (person: RoutingPerson) => {
    const found = summaries.get(person.id);
    if (found === undefined) throw new Error("A person read moments ago");
    return found;
  };
  return {
    personId,
    steps: walk.steps.map(({ person, unavailable }) => ({
      person: summary(person),
      unavailable,
      awayUntil: person.awayUntil,
    })),
    end: walk.end,
    loopsTo: walk.loopsTo,
  };
}
