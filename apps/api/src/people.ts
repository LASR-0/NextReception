import {
  PEOPLE_SEARCH,
  type PeopleSearchResult,
  type PersonSummary,
} from "@nextreception/contract";
import type { Database } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";
import { refusal } from "./parse-body.js";

// People as configuration shows them (brief 2, D5): to choose a button's
// recipients. Anyone HRT lists can be chosen
// (D49); someone made inactive stays findable, flagged, since they may
// still be listed somewhere.

// The columns a PersonSummary needs, and no others (never a mobile).
export const personSummarySelect = {
  id: true,
  firstName: true,
  lastName: true,
  isActive: true,
  department: { select: { name: true } },
  location: { select: { name: true } },
} as const satisfies Prisma.PersonSelect;

interface PersonWithPlaces {
  id: number;
  firstName: string;
  lastName: string;
  isActive: boolean;
  department: { name: string };
  location: { name: string };
}

// A job title as recipients match it (D85): HRT's text, trimmed, case
// ignored.
export const jobTitleKey = (title: string) =>
  title.trim().toLocaleLowerCase("en-AU");

// People by name, then id, as every list of them is shown.
type Named = Pick<PersonSummary, "id" | "name">;
export function byName(a: Named, b: Named): number {
  return a.name.localeCompare(b.name, "en-AU") || a.id - b.id;
}

export function toPersonSummary(person: PersonWithPlaces): PersonSummary {
  return {
    id: person.id,
    name: `${person.firstName} ${person.lastName}`,
    departmentName: person.department.name,
    locationName: person.location.name,
    isActive: person.isActive,
  };
}

// Text as the search compares it: without case, accents or punctuation, so
// "zoe" finds Zoe written with an accent, and "obrien" finds "O'Brien".
export function folded(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en-AU")
    .replace(/[^\p{L}\p{N}\s]/gu, "");
}

// The people whose preferred or legal names hold every word searched for.
// Active people come first and inactive ones last, as they can't be added
// (D2); in each, those at the site's location first (D49), then by name. HRT's
// people number in the hundreds, so they're matched here rather than in
// SQL, whose LIKE ignores the case of English letters only. Only the
// columns shown are read.
export async function searchPeople(
  db: Database,
  query: string,
  siteId?: number,
): Promise<PeopleSearchResult> {
  let ownLocationId: number | null = null;
  if (siteId !== undefined) {
    const site = await db.site.findUnique({
      where: { id: siteId },
      select: { locationId: true },
    });
    if (site === null) {
      throw refusal([
        {
          path: "siteId",
          rule: "site_not_found",
          sentence: "There's no site with that id.",
        },
      ]);
    }
    ownLocationId = site.locationId;
  }
  return findPeople(db, query, ownLocationId, () => true);
}

// People who could be someone's backup (D117), for anyone HRT has: active
// people only, never themselves, their own location's first.
export async function searchBackupChoices(
  db: Database,
  query: string,
  personId: number,
): Promise<PeopleSearchResult> {
  const person = await db.person.findUnique({
    where: { id: personId },
    select: { locationId: true },
  });
  return findPeople(
    db,
    query,
    person?.locationId ?? null,
    (found) => found.isActive && found.id !== personId,
  );
}

// The people whose names hold every word, among those `include` takes.
async function findPeople(
  db: Database,
  query: string,
  ownLocationId: number | null,
  include: (person: { id: number; isActive: boolean }) => boolean,
): Promise<PeopleSearchResult> {
  const words = folded(query)
    .split(/\s+/u)
    .filter((word) => word !== "");
  const people = await db.person.findMany({
    select: {
      ...personSummarySelect,
      legalFirstName: true,
      legalLastName: true,
      locationId: true,
    },
  });
  const found = people
    .filter(include)
    .filter((person) => {
      const names = folded(
        [
          person.firstName,
          person.lastName,
          person.legalFirstName,
          person.legalLastName,
        ].join(" "),
      );
      return words.every((word) => names.includes(word));
    })
    .map((person) => ({
      summary: toPersonSummary(person),
      own: person.locationId === ownLocationId,
    }))
    .sort(
      (a, b) =>
        Number(b.summary.isActive) - Number(a.summary.isActive) ||
        Number(b.own) - Number(a.own) ||
        byName(a.summary, b.summary),
    );
  return {
    people: found.slice(0, PEOPLE_SEARCH.results).map(({ summary }) => summary),
    more: found.length > PEOPLE_SEARCH.results,
  };
}
