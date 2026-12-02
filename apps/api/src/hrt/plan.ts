import type { HrtSnapshot } from "./client.js";

// Turns what HRT sent into the rows the sync writes, without touching the
// database, so every rule here can be tested on its own:
//
// - HRT's placeholder rows (id -1, which HRT uses to mean "any") are
//   skipped, for departments and locations alike (decision D30).
// - Each location gets the time zone for its state. A location whose state
//   the map doesn't list is left out, with its people, and the states are
//   reported (decision D40, in place of D12's failing the whole sync). If
//   no location's state is listed, the sync fails instead: a broken map
//   mustn't make everyone inactive.
// - Each person's shown names are their preferred ones, falling back to
//   legal, and their email is built from those exactly as HRT builds it:
//   whitespace removed, lowercased, at the email domain.
// - A person is active only if HRT says so and their finish date, if any,
//   hasn't passed.
// - Managers come from HRT's users: a user who manages a department becomes
//   a manager through the employee record they're linked to. Users with no
//   link, or a link to someone not synced, are counted, not guessed.
// - For everyone with an HRT login, the derived email is compared with the
//   login's (decision D11). Only the counts leave this function: they show
//   how well the rule matches real addresses, without storing or logging
//   any address twice.

export const PLACEHOLDER_ID = -1;

export class SyncProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncProblem";
  }
}

export interface PlannedLocation {
  hrtId: number;
  name: string;
  state: string;
  timezone: string;
  isActive: boolean;
}

export interface PlannedDepartment {
  hrtId: number;
  name: string;
  parentHrtId: number | null;
  level: number;
  isActive: boolean;
}

export interface PlannedPerson {
  hrtId: number;
  firstName: string;
  lastName: string;
  legalFirstName: string;
  legalLastName: string;
  title: string;
  departmentHrtId: number;
  locationHrtId: number;
  mobile: string | null;
  isActive: boolean;
  derivedEmail: string;
}

export interface SyncPlan {
  locations: PlannedLocation[];
  departments: PlannedDepartment[];
  people: PlannedPerson[];
  // Pairs of department and person HRT ids.
  managers: { departmentHrtId: number; personHrtId: number }[];
  // Locations left out because the map doesn't list their state, and
  // those states, sorted (D40).
  locationsSkipped: number;
  statesSkipped: string[];
  // Employees left out because their department or location isn't synced.
  peopleSkipped: number;
  // Users who manage a department but aren't linked to a synced employee.
  managersUnlinked: number;
  // People with an HRT login, and how many of their derived emails differ
  // from it (D11).
  emailsCompared: number;
  emailsDiffering: number;
}

// HRT's own rule (NextHRT lib/employee-email.ts, emailNamePart).
export const emailNamePart = (name: string) =>
  name.replace(/\s+/g, "").toLowerCase();

// An empty or all-space value counts as none.
const blankToNull = (value: string | null) => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

const preferred = (preferredName: string | null, legal: string) => {
  const trimmed = preferredName?.trim() ?? "";
  return trimmed === "" ? legal.trim() : trimmed;
};

export function planSync(
  snapshot: HrtSnapshot,
  {
    emailDomain,
    stateTimeZones,
    now,
  }: {
    emailDomain: string;
    stateTimeZones: ReadonlyMap<string, string>;
    now: Date;
  },
): SyncPlan {
  const locations: PlannedLocation[] = [];
  const statesSkipped = new Set<string>();
  let locationsSkipped = 0;
  for (const location of snapshot.locations) {
    if (location.id === PLACEHOLDER_ID) continue;
    const state = location.state.trim();
    const timezone = stateTimeZones.get(state.toUpperCase());
    if (timezone === undefined) {
      locationsSkipped += 1;
      statesSkipped.add(state);
      continue;
    }
    locations.push({
      hrtId: location.id,
      name: location.name.trim(),
      state,
      timezone,
      isActive: location.isActive,
    });
  }
  if (locations.length === 0 && locationsSkipped > 0) {
    throw new SyncProblem(
      `None of HRT's locations has a state STATE_TIME_ZONES lists (HRT's states: ${[...statesSkipped].sort().join(", ")}).`,
    );
  }

  const departments = snapshot.departments
    .filter((department) => department.id !== PLACEHOLDER_ID)
    .map((department) => ({
      hrtId: department.id,
      name: department.name.trim(),
      parentHrtId: department.parentDepartmentId,
      level: department.level,
      isActive: department.isActive,
    }));
  const departmentIds = new Set(departments.map((d) => d.hrtId));
  for (const department of departments) {
    if (
      department.parentHrtId !== null &&
      !departmentIds.has(department.parentHrtId)
    ) {
      throw new SyncProblem(
        `HRT's department "${department.name}" has a parent department that isn't in HRT's list.`,
      );
    }
  }

  const locationIds = new Set(locations.map((l) => l.hrtId));
  const placed = snapshot.employees.filter(
    (e) => departmentIds.has(e.departmentId) && locationIds.has(e.locationId),
  );
  const people = placed.map((employee) => {
    const firstName = preferred(
      employee.preferredFirstName,
      employee.legalFirstName,
    );
    const lastName = preferred(
      employee.preferredLastName,
      employee.legalLastName,
    );
    const finished = employee.finishDate !== null && employee.finishDate < now;
    return {
      hrtId: employee.id,
      firstName,
      lastName,
      legalFirstName: employee.legalFirstName.trim(),
      legalLastName: employee.legalLastName.trim(),
      title: employee.title.trim(),
      departmentHrtId: employee.departmentId,
      locationHrtId: employee.locationId,
      mobile: blankToNull(employee.mobile),
      isActive: employee.isActive && !finished,
      derivedEmail: `${emailNamePart(firstName)}.${emailNamePart(lastName)}@${emailDomain}`,
    };
  });

  const personIds = new Set(people.map((p) => p.hrtId));
  const managers = new Map<
    string,
    { departmentHrtId: number; personHrtId: number }
  >();
  let managersUnlinked = 0;
  for (const user of snapshot.users) {
    const departmentsManaged = user.managedDepartments
      .map((d) => d.id)
      .filter((d) => departmentIds.has(d));
    if (departmentsManaged.length === 0) continue;
    if (user.employeeId === null || !personIds.has(user.employeeId)) {
      managersUnlinked += 1;
      continue;
    }
    for (const departmentHrtId of departmentsManaged) {
      managers.set(`${String(departmentHrtId)}:${String(user.employeeId)}`, {
        departmentHrtId,
        personHrtId: user.employeeId,
      });
    }
  }

  const derivedEmail = new Map(people.map((p) => [p.hrtId, p.derivedEmail]));
  let emailsCompared = 0;
  let emailsDiffering = 0;
  for (const user of snapshot.users) {
    if (user.employeeId === null) continue;
    const derived = derivedEmail.get(user.employeeId);
    if (derived === undefined) continue;
    emailsCompared += 1;
    if (user.email.trim().toLowerCase() !== derived) emailsDiffering += 1;
  }

  return {
    locations,
    departments,
    people,
    managers: [...managers.values()],
    emailsCompared,
    emailsDiffering,
    locationsSkipped,
    statesSkipped: [...statesSkipped].sort(),
    peopleSkipped: snapshot.employees.length - placed.length,
    managersUnlinked,
  };
}
