import type { SetupButton, SetupRecipient } from "@nextreception/contract";
import type { DatabaseClient } from "./db.js";
import type { ButtonType } from "./generated/prisma/enums.js";
import { jobTitleKey } from "./people.js";
import { publishedSetup } from "./publish.js";

// Who is told about a visit (brief 4, C1), worked out when the arrival
// emails are queued, from the published setup, HRT's people as synced and
// who is away that day (architecture decision 9: "at send time").
//
// Who comes first is the configuration's (D88; brief 4, decision 5):
//
// - A sign-in: the host picked; for a department, each of its active HRT
//   managers based at the site (D86).
// - A notify button: its list (D85): people, a department's managers at the
//   site, everyone at the site with a job title.
// - A delivery: its courier's routing (D66): the button's list (dispatch),
//   or the person picked.
//
// Each is then replaced by the first available person down their backup
// chain: available means active in HRT, not away today in their own site's
// zone, and with an email address. A chain that loops or runs out, or a
// first choice that stands for nobody (a department with no manager at the
// site, a job title no one holds), sends to the button's fallback group:
// each of them directly, skipping anyone unavailable, without following
// their chains, so one dead end can't fan out (D88 c). Each person is told
// once, however many routes reach them, with a note of how they were
// chosen. Nothing here is written to the database.

export interface RoutingPerson {
  id: number;
  name: string;
  firstName: string;
  isActive: boolean;
  // The override, else the derived address; null when neither is usable.
  email: string | null;
  backupPersonId: number | null;
  locationId: number;
  title: string;
  away: boolean;
}

export interface RoutingDepartment {
  id: number;
  name: string;
  isActive: boolean;
  managers: number[];
}

// What routing reads, loaded once.
export interface RoutingDirectory {
  people: Map<number, RoutingPerson>;
  // Everyone by their address, active people first.
  byEmail: Map<string, number[]>;
  departments: Map<number, RoutingDepartment>;
}

export interface Recipient {
  personId: number;
  email: string;
  firstName: string;
  routeNote: string;
}

export interface Route {
  recipients: Recipient[];
  // True when the fallback group was used: a chain looped or ran out, or a
  // first choice stood for nobody.
  usedFallback: boolean;
}

// The visit, as far as routing needs it.
export interface VisitToRoute {
  buttonType: ButtonType;
  hostPersonId: number | null;
  hostDepartmentId: number | null;
  // DELIVERY: the courier's routing, as published (D66).
  courierRouting: "DISPATCH" | "RECIPIENT" | null;
}

// A visit row, as far as routeVisit needs it.
export interface VisitRowToRoute {
  siteId: number;
  buttonId: number | null;
  buttonType: ButtonType;
  hostPersonId: number | null;
  hostDepartmentId: number | null;
  deliveryCompanyId: number | null;
}

const nameKey = (name: string) => name.toLocaleLowerCase("en-AU");

// Today's date in a zone, YYYY-MM-DD, as away periods are stored.
export function dayIn(timeZone: string, now: Date): string {
  return Temporal.Instant.fromEpochMilliseconds(now.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .toString();
}

export async function loadRoutingDirectory(
  client: DatabaseClient,
  now: Date,
): Promise<RoutingDirectory> {
  const rows = await client.person.findMany({
    select: {
      id: true,
      firstName: true,
      lastName: true,
      isActive: true,
      derivedEmail: true,
      emailOverride: true,
      backupPersonId: true,
      locationId: true,
      title: true,
      location: { select: { timezone: true } },
      away: { select: { firstDay: true, lastDay: true } },
    },
  });
  const people = new Map<number, RoutingPerson>();
  const byEmail = new Map<string, number[]>();
  for (const row of rows) {
    const email = (row.emailOverride ?? row.derivedEmail).trim().toLowerCase();
    // Away in their own site's zone (D91).
    const today = dayIn(row.location.timezone, now);
    const away =
      row.away !== null &&
      row.away.firstDay <= today &&
      today <= row.away.lastDay;
    people.set(row.id, {
      id: row.id,
      name: `${row.firstName} ${row.lastName}`,
      firstName: row.firstName,
      isActive: row.isActive,
      email: email.includes("@") ? email : null,
      backupPersonId: row.backupPersonId,
      locationId: row.locationId,
      title: jobTitleKey(row.title),
      away,
    });
    const known = byEmail.get(email) ?? [];
    byEmail.set(email, row.isActive ? [row.id, ...known] : [...known, row.id]);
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
    people,
    byEmail,
    departments: new Map(
      departments.map((d) => [
        d.id,
        {
          id: d.id,
          name: d.name,
          isActive: d.isActive,
          managers: d.managers.map((m) => m.personId),
        },
      ]),
    ),
  };
}

// Why someone can't be told now, or null when they can.
export function unavailableBecause(person: RoutingPerson): string | null {
  if (!person.isActive) return "no longer active in HRT";
  if (person.away) return "away";
  if (person.email === null) return "no email address";
  return null;
}

// A department's active HRT managers based at the site's location (D86).
function managersAt(
  directory: RoutingDirectory,
  department: RoutingDepartment | undefined,
  locationId: number,
): number[] {
  if (department === undefined) return [];
  return department.managers.filter((id) => {
    const person = directory.people.get(id);
    return person?.isActive === true && person.locationId === locationId;
  });
}

// One first choice: the people it stands for, and how it reads in a note.
interface Choice {
  people: number[];
  note: (person: RoutingPerson) => string;
}

// The people a published recipient stands for (D85, D86).
export function recipientPeople(
  directory: RoutingDirectory,
  recipient: SetupRecipient,
  locationId: number,
): number[] {
  switch (recipient.kind) {
    case "PERSON":
      // Someone HRT has made inactive too: their chain passes them by.
      return (directory.byEmail.get(recipient.email) ?? []).slice(0, 1);
    case "DEPARTMENT_MANAGERS": {
      const department = [...directory.departments.values()].find(
        (d) => nameKey(d.name) === nameKey(recipient.department),
      );
      return managersAt(directory, department, locationId);
    }
    case "JOB_TITLE": {
      const title = jobTitleKey(recipient.jobTitle);
      return [...directory.people.values()]
        .filter(
          (p) => p.isActive && p.locationId === locationId && p.title === title,
        )
        .map((p) => p.id);
    }
  }
}

function hostChoices(
  directory: RoutingDirectory,
  visit: VisitToRoute,
  locationId: number,
): Choice[] {
  if (visit.hostPersonId !== null) {
    return [{ people: [visit.hostPersonId], note: () => "The host picked" }];
  }
  if (visit.hostDepartmentId !== null) {
    const department = directory.departments.get(visit.hostDepartmentId);
    return [
      {
        people: managersAt(directory, department, locationId),
        note: () =>
          `A manager of ${department?.name ?? "the department"}, the department picked`,
      },
    ];
  }
  return [];
}

function listChoices(
  directory: RoutingDirectory,
  button: SetupButton | undefined,
  locationId: number,
): Choice[] {
  return (button?.recipients ?? [])
    .filter((r) => r.role === "RECIPIENT")
    .map((recipient) => ({
      people: recipientPeople(directory, recipient, locationId),
      note: () => "On the button's list",
    }));
}

// Who comes first for a visit, from its button as published.
function firstChoices(
  directory: RoutingDirectory,
  visit: VisitToRoute,
  button: SetupButton | undefined,
  locationId: number,
): Choice[] {
  switch (visit.buttonType) {
    case "CHECK_IN":
      return hostChoices(directory, visit, locationId);
    case "NOTIFY":
      return listChoices(directory, button, locationId);
    case "DELIVERY": {
      // A courier no longer published goes by whether a person was picked.
      const toPerson =
        visit.courierRouting === "RECIPIENT" ||
        (visit.courierRouting === null &&
          (visit.hostPersonId !== null || visit.hostDepartmentId !== null));
      return toPerson
        ? hostChoices(directory, visit, locationId)
        : listChoices(directory, button, locationId);
    }
    case "SIGN_OUT":
      return [];
  }
}

// Follows a backup chain from someone to the first available person, with
// the people passed by; null when it loops or runs out.
export function followChain(
  directory: RoutingDirectory,
  startId: number,
): { person: RoutingPerson; passed: { name: string; why: string }[] } | null {
  const seen = new Set<number>();
  const passed: { name: string; why: string }[] = [];
  let id: number | null = startId;
  while (id !== null) {
    if (seen.has(id)) return null;
    seen.add(id);
    const person = directory.people.get(id);
    if (person === undefined) return null;
    const why = unavailableBecause(person);
    if (why === null) return { person, passed };
    passed.push({ name: person.name, why });
    id = person.backupPersonId;
  }
  return null;
}

const inPlaceOf = (passed: { name: string; why: string }[]) =>
  passed.length === 0
    ? ""
    : `, in place of ${passed.map((p) => `${p.name} (${p.why})`).join(" and ")}`;

export function routeWithDirectory(
  directory: RoutingDirectory,
  visit: VisitToRoute,
  button: SetupButton | undefined,
  locationId: number,
): Route {
  const recipients: Recipient[] = [];
  const add = (person: RoutingPerson, routeNote: string) => {
    if (person.email === null) return;
    if (recipients.some((r) => r.personId === person.id)) return;
    recipients.push({
      personId: person.id,
      email: person.email,
      firstName: person.firstName,
      routeNote,
    });
  };

  const choices = firstChoices(directory, visit, button, locationId);
  let deadEnd = choices.length === 0;
  for (const choice of choices) {
    if (choice.people.length === 0) deadEnd = true;
    for (const id of choice.people) {
      const first = directory.people.get(id);
      const reached = followChain(directory, id);
      if (first === undefined || reached === null) {
        deadEnd = true;
        continue;
      }
      add(reached.person, `${choice.note(first)}${inPlaceOf(reached.passed)}`);
    }
  }

  if (deadEnd) {
    for (const recipient of (button?.recipients ?? []).filter(
      (r) => r.role === "FALLBACK",
    )) {
      for (const id of recipientPeople(directory, recipient, locationId)) {
        const person = directory.people.get(id);
        if (person === undefined || unavailableBecause(person) !== null) {
          continue;
        }
        add(
          person,
          "In the fallback group, as someone to be told couldn't be reached",
        );
      }
    }
  }

  return { recipients, usedFallback: deadEnd };
}

// Who to tell about a visit now, from its site's published setup.
export async function routeVisit(
  client: DatabaseClient,
  visit: VisitRowToRoute,
  now: Date,
): Promise<Route> {
  const site = await client.site.findUniqueOrThrow({
    where: { id: visit.siteId },
    select: { locationId: true },
  });
  const setup = (await publishedSetup(client, visit.siteId))?.setup ?? null;
  const button =
    visit.buttonId === null
      ? undefined
      : setup?.buttons.find((b) => b.id === visit.buttonId);
  const courier =
    visit.deliveryCompanyId === null
      ? undefined
      : button?.couriers.find((c) => c.id === visit.deliveryCompanyId);
  const directory = await loadRoutingDirectory(client, now);
  return routeWithDirectory(
    directory,
    {
      buttonType: visit.buttonType,
      hostPersonId: visit.hostPersonId,
      hostDepartmentId: visit.hostDepartmentId,
      courierRouting: courier?.routing ?? null,
    },
    button,
    site.locationId,
  );
}
