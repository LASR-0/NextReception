import type { VisitSummary } from "@nextreception/contract";
import { dayIn } from "./times.js";

// What the Visits page (brief 5, C1) makes of a day's visits: each one's
// status in words, the day's counts, and the filters. The counts are of
// the whole day, so with no filter they match the table.

// The VisitStatus pattern: always a word, with one of Primer's Label
// colours (design system). Brief 5's five states, which are newer than the
// design system's list.
export type StatusVariant = "success" | "attention" | "done" | "secondary";

export interface Status {
  label: string;
  variant: StatusVariant;
}

export function statusOf(visit: VisitSummary): Status {
  switch (visit.status) {
    case "DELIVERED":
      return { label: "Delivered", variant: "secondary" };
    case "SIGNED_OUT":
      return visit.signOutMethod === "VISIT_WINDOW" ||
        visit.signOutMethod === "END_OF_DAY"
        ? { label: "Signed out automatically", variant: "done" }
        : { label: "Signed out", variant: "secondary" };
    case "SIGNED_IN":
      return isWaiting(visit)
        ? { label: "Waiting for a host", variant: "attention" }
        : { label: "On site", variant: "success" };
  }
}

// Someone was told and nobody has said they're coming.
const isWaiting = (visit: VisitSummary) =>
  visit.status === "SIGNED_IN" &&
  visit.anyoneTold &&
  visit.claimedByName === null;

export interface DayCounts {
  onSite: number;
  signedIn: number;
  waiting: number;
  deliveries: number;
}

// The counts for the day listed (`date`, in the site's zone). A visitor
// still there from an earlier day is on site, but wasn't signed in that
// day. Deliveries are never signed in (D82).
export function countsOf(
  visits: readonly VisitSummary[],
  date: string,
  timeZone: string,
): DayCounts {
  const thatDay = (visit: VisitSummary) =>
    dayIn(timeZone, visit.signedInAt) === date;
  return {
    onSite: visits.filter((v) => v.status === "SIGNED_IN").length,
    signedIn: visits.filter((v) => v.status !== "DELIVERED" && thatDay(v))
      .length,
    waiting: visits.filter(isWaiting).length,
    deliveries: visits.filter((v) => v.status === "DELIVERED" && thatDay(v))
      .length,
  };
}

// The On site and Signed out filter. A delivery was never on site.
export type Showing = "all" | "on-site" | "signed-out";

export interface VisitFilters {
  showing: Showing;
  // A button's label, or null for every type.
  type: string | null;
  search: string;
}

export const NO_FILTERS: VisitFilters = {
  showing: "all",
  type: null,
  search: "",
};

// A visit's name as listed: a delivery may have no visitor name (D87),
// so its courier's.
export const nameOf = (visit: VisitSummary): string =>
  visit.visitorName !== ""
    ? visit.visitorName
    : (visit.courierName ?? "Delivery");

// The words a search looks in: what the table shows.
const searchedIn = (visit: VisitSummary) =>
  [
    nameOf(visit),
    visit.visitorCompany,
    visit.courierName,
    visit.hostName,
    visit.claimedByName,
    visit.buttonLabel,
  ]
    .filter((text) => text !== null)
    .join("\n")
    .toLocaleLowerCase("en-AU");

export function filterVisits(
  visits: readonly VisitSummary[],
  { showing, type, search }: VisitFilters,
): VisitSummary[] {
  const words = search
    .toLocaleLowerCase("en-AU")
    .split(/\s+/)
    .filter((word) => word !== "");
  return visits.filter(
    (visit) =>
      (showing === "all" ||
        (showing === "on-site") === (visit.status === "SIGNED_IN")) &&
      (type === null || visit.buttonLabel === type) &&
      words.every((word) => searchedIn(visit).includes(word)),
  );
}

// The types to filter by: the buttons the day's visits came through, by
// label, in order.
export const typesOf = (visits: readonly VisitSummary[]): string[] =>
  [...new Set(visits.map((v) => v.buttonLabel))].sort((a, b) =>
    a.localeCompare(b, "en-AU"),
  );

const QUARTER_MS = 15 * 60_000;

// The times a visit's window can be set to end (C4): each quarter hour
// after now up to `latest` (the API's latestLeave), `latest` itself, and
// the time it ends now if that's still to come, in order. Australia's
// zones are all whole quarter hours from UTC, so a quarter hour in UTC is
// one in the site's zone. None when it can't be set (`latest` is null).
export function leaveTimes(
  now: Date,
  latest: string | null,
  current: string | null,
): Date[] {
  if (latest === null) return [];
  const end = new Date(latest).getTime();
  const times = new Set<number>();
  for (
    let at = Math.floor(now.getTime() / QUARTER_MS) * QUARTER_MS + QUARTER_MS;
    at <= end;
    at += QUARTER_MS
  ) {
    times.add(at);
  }
  if (end > now.getTime()) times.add(end);
  if (current !== null) {
    const at = new Date(current).getTime();
    if (at > now.getTime() && at <= end) times.add(at);
  }
  return [...times].sort((a, b) => a - b).map((at) => new Date(at));
}
