import type {
  AwayPeriod,
  ChainStep,
  EmailChain,
  SitePerson,
} from "@nextreception/contract";
import { formatShortDate } from "./times.js";

// What the People page (brief 5, D2) makes of a site's people: each one's
// status in words, and the filters. The status is the API's (why they
// can't be told now, as routing decides it), so the page says what an
// email would do.

export type PersonStatusVariant =
  "success" | "attention" | "danger" | "secondary";

export interface PersonStatus {
  label: string;
  variant: PersonStatusVariant;
}

export function statusOf(person: SitePerson): PersonStatus {
  switch (person.unavailable) {
    case "INACTIVE":
      return { label: "No longer active", variant: "secondary" };
    case "AWAY":
      return {
        label:
          person.away === null
            ? "Away"
            : `Away until ${formatShortDate(person.away.lastDay)}`,
        variant: "attention",
      };
    case "NO_EMAIL":
      return { label: "No email address", variant: "danger" };
    case null:
      return { label: "Available", variant: "success" };
  }
}

// An away period still to come, e.g. "Away from Mon 21 Dec"; null when
// there's none, or it has started.
export function comingAway(person: SitePerson, today: string): string | null {
  if (person.away === null || person.away.firstDay <= today) return null;
  return `Away from ${formatShortDate(person.away.firstDay)}`;
}

export type PeopleShowing =
  "active" | "away" | "cant-be-told" | "inactive" | "everyone";

export const PEOPLE_SHOWING: readonly {
  value: PeopleShowing;
  label: string;
}[] = [
  { value: "active", label: "Active" },
  { value: "away", label: "Away now" },
  { value: "cant-be-told", label: "Can't be told now" },
  { value: "inactive", label: "No longer active" },
  { value: "everyone", label: "Everyone" },
];

export interface PeopleFilters {
  showing: PeopleShowing;
  // A department's name; null for every department.
  department: string | null;
  search: string;
}

export const NO_PEOPLE_FILTERS: PeopleFilters = {
  showing: "active",
  department: null,
  search: "",
};

function shows(person: SitePerson, showing: PeopleShowing): boolean {
  switch (showing) {
    case "active":
      return person.isActive;
    case "away":
      return person.unavailable === "AWAY";
    case "cant-be-told":
      return person.isActive && person.unavailable !== null;
    case "inactive":
      return !person.isActive;
    case "everyone":
      return true;
  }
}

// Text as the search compares it: without case or accents.
const folded = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-AU");

// The people shown: those the status and department take, whose name or
// email holds every word searched for.
export function filterPeople(
  people: readonly SitePerson[],
  { showing, department, search }: PeopleFilters,
): SitePerson[] {
  const words = folded(search)
    .split(/\s+/)
    .filter((word) => word !== "");
  return people.filter((person) => {
    if (!shows(person, showing)) return false;
    if (department !== null && person.departmentName !== department) {
      return false;
    }
    const text = folded(`${person.name} ${person.email}`);
    return words.every((word) => text.includes(word));
  });
}

// The departments people are in, by name, for the filter.
export const departmentsOf = (people: readonly SitePerson[]): string[] =>
  [...new Set(people.map((p) => p.departmentName))].sort((a, b) =>
    a.localeCompare(b, "en-AU"),
  );

// An away period in words, e.g. "Away until Fri 18 Dec", "Away from Mon 21
// Dec to Wed 23 Dec", "Away on Mon 21 Dec".
export function awayText(
  away: Pick<AwayPeriod, "firstDay" | "lastDay">,
  today: string,
): string {
  const last = formatShortDate(away.lastDay);
  if (away.firstDay <= today) return `Away until ${last}`;
  if (away.firstDay === away.lastDay) return `Away on ${last}`;
  return `Away from ${formatShortDate(away.firstDay)} to ${last}`;
}

// Why someone in a chain is passed by; null for the one told.
export function whyPassed(step: ChainStep): string | null {
  switch (step.unavailable) {
    case "AWAY":
      return step.awayUntil === null
        ? "away"
        : `away until ${formatShortDate(step.awayUntil)}`;
    case "INACTIVE":
      return "no longer active in HRT";
    case "NO_EMAIL":
      return "no email address";
    case null:
      return null;
  }
}

const TO_FALLBACK =
  "A visitor's email goes to the button's fallback group instead.";

// What a chain that reaches nobody means; null when someone is told.
export function chainEnding(chain: EmailChain): string | null {
  const last = chain.steps.at(-1);
  if (chain.end === "TOLD" || last === undefined) return null;
  if (chain.end === "LOOP") {
    const back = chain.steps.find((s) => s.person.id === chain.loopsTo);
    return `Nobody down this chain can be told now: ${last.person.name}'s backup is ${back?.person.name ?? "someone already passed"}, so it comes back round. ${TO_FALLBACK}`;
  }
  return `Nobody down this chain can be told now, and ${last.person.name} has no backup. ${TO_FALLBACK}`;
}
