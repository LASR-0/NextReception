import type { VisitSummary } from "@nextreception/contract";
import { describe, expect, test } from "vitest";
import {
  NO_FILTERS,
  countsOf,
  filterVisits,
  leaveTimes,
  nameOf,
  statusOf,
  typesOf,
} from "./visit-view.js";
import { aVisit } from "./test/visits.js";

// Every visitor, host and company is invented.

const signedOut = (method: VisitSummary["signOutMethod"]) =>
  aVisit({
    status: "SIGNED_OUT",
    signedOutAt: "2026-12-14T01:00:00Z",
    signOutMethod: method,
  });
const delivery = aVisit({
  status: "DELIVERED",
  buttonType: "DELIVERY",
  buttonLabel: "Delivery",
  visitorName: "",
  visitorCompany: null,
  hostName: null,
  courierName: "Example Couriers",
  expectedOutAt: null,
});

describe("a visit's status", () => {
  test("is waiting for a host when someone was told and nobody has claimed it", () => {
    expect(statusOf(aVisit())).toEqual({
      label: "Waiting for a host",
      variant: "attention",
    });
  });

  test("is on site once claimed, or when nobody was told", () => {
    const onSite = { label: "On site", variant: "success" };
    expect(statusOf(aVisit({ claimedByName: "Hal Example" }))).toEqual(onSite);
    expect(statusOf(aVisit({ anyoneTold: false }))).toEqual(onSite);
  });

  test("says whether a sign-out was automatic", () => {
    const automatic = { label: "Signed out automatically", variant: "done" };
    expect(statusOf(signedOut("VISIT_WINDOW"))).toEqual(automatic);
    expect(statusOf(signedOut("END_OF_DAY"))).toEqual(automatic);
    for (const method of ["KIOSK", "HOST_LINK", "DASHBOARD"] as const) {
      expect(statusOf(signedOut(method))).toEqual({
        label: "Signed out",
        variant: "secondary",
      });
    }
  });

  test("is delivered for a delivery", () => {
    expect(statusOf(delivery)).toEqual({
      label: "Delivered",
      variant: "secondary",
    });
  });
});

describe("a day's counts", () => {
  test("count who is on site, who signed in that day, who is waiting and the deliveries", () => {
    const visits = [
      aVisit(),
      aVisit({ claimedByName: "Hal Example" }),
      // Still here from Friday: on site, but not signed in today.
      aVisit({ signedInAt: "2026-12-11T23:00:00Z", anyoneTold: false }),
      signedOut("KIOSK"),
      delivery,
    ];
    expect(countsOf(visits, "2026-12-14", "Australia/Brisbane")).toEqual({
      onSite: 3,
      signedIn: 3,
      waiting: 1,
      deliveries: 1,
    });
  });

  test("count by the site's day, not UTC's", () => {
    // Monday morning in Brisbane is still Sunday in UTC.
    expect(
      countsOf([aVisit()], "2026-12-14", "Australia/Brisbane").signedIn,
    ).toBe(1);
    expect(countsOf([aVisit()], "2026-12-13", "UTC").signedIn).toBe(1);
  });
});

describe("the filters", () => {
  const meeting = aVisit({ visitorName: "Alex Sample" });
  const claimed = aVisit({
    visitorName: "Riley Example",
    visitorCompany: "Coastal Example",
    buttonLabel: "Contractor",
    claimedByName: "Dana Host",
  });
  const gone = signedOut("END_OF_DAY");
  const all = [meeting, claimed, gone, delivery];

  test("show everything with none set", () => {
    expect(filterVisits(all, NO_FILTERS)).toEqual(all);
  });

  test("show those on site, or those gone (a delivery among them)", () => {
    expect(filterVisits(all, { ...NO_FILTERS, showing: "on-site" })).toEqual([
      meeting,
      claimed,
    ]);
    expect(filterVisits(all, { ...NO_FILTERS, showing: "signed-out" })).toEqual(
      [gone, delivery],
    );
  });

  test("show one type", () => {
    expect(filterVisits(all, { ...NO_FILTERS, type: "Contractor" })).toEqual([
      claimed,
    ]);
  });

  test("search every word, in any case, across what the table shows", () => {
    const search = (text: string) =>
      filterVisits(all, { ...NO_FILTERS, search: text });
    expect(search("riley")).toEqual([claimed]);
    expect(search("  COASTAL  ")).toEqual([claimed]);
    expect(search("dana host")).toEqual([claimed]);
    expect(search("couriers")).toEqual([delivery]);
    expect(search("alex coastal")).toEqual([]);
  });

  test("offer the types the day's visits came through, by name", () => {
    expect(typesOf(all)).toEqual([
      "Contractor",
      "Delivery",
      "Here for a meeting",
    ]);
  });
});

test("a delivery without a visitor's name goes by its courier", () => {
  expect(nameOf(delivery)).toBe("Example Couriers");
  expect(nameOf(aVisit({ visitorName: "Alex Sample" }))).toBe("Alex Sample");
});

describe("the times a visit's window can end", () => {
  // 10:07 am in Brisbane; the latest it can end is 11:00 am.
  const now = new Date("2026-12-14T00:07:00Z");
  const times = (latest: string | null, current: string | null = null) =>
    leaveTimes(now, latest, current).map((at) => at.toISOString());

  test("are each quarter hour from now up to the latest", () => {
    expect(times("2026-12-14T01:00:00Z")).toEqual([
      "2026-12-14T00:15:00.000Z",
      "2026-12-14T00:30:00.000Z",
      "2026-12-14T00:45:00.000Z",
      "2026-12-14T01:00:00.000Z",
    ]);
  });

  test("end at the latest, on a quarter hour or not", () => {
    expect(times("2026-12-14T00:40:00Z")).toEqual([
      "2026-12-14T00:15:00.000Z",
      "2026-12-14T00:30:00.000Z",
      "2026-12-14T00:40:00.000Z",
    ]);
  });

  test("include the time it ends now, if still to come", () => {
    expect(times("2026-12-14T00:30:00Z", "2026-12-14T00:22:00Z")).toEqual([
      "2026-12-14T00:15:00.000Z",
      "2026-12-14T00:22:00.000Z",
      "2026-12-14T00:30:00.000Z",
    ]);
    expect(times("2026-12-14T00:30:00Z", "2026-12-14T00:05:00Z")).toHaveLength(
      2,
    );
  });

  test("are none when it can't be set, or it's too late", () => {
    expect(times(null)).toEqual([]);
    expect(times("2026-12-14T00:07:00Z")).toEqual([]);
  });
});
