import { expect, test } from "vitest";
import { addressedSite, startingSite } from "./site-choice.js";

const north = {
  id: 2,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const south = {
  id: 1,
  displayName: "Example South",
  timezone: "Australia/Sydney",
};
const sites = [north, south];

test("starts at the site last chosen in this browser", () => {
  expect(startingSite(sites, south.id, north.id)).toBe(south);
});

test("else at the person's own site", () => {
  expect(startingSite(sites, null, south.id)).toBe(south);
});

test("passes over a remembered site that's gone", () => {
  expect(startingSite(sites, 99, south.id)).toBe(south);
});

test("else at the first site by name", () => {
  expect(startingSite(sites, null, null)).toBe(north);
  expect(startingSite(sites, 99, 98)).toBe(north);
});

test("is none when there are no sites", () => {
  expect(startingSite([], 1, 1)).toBeNull();
});

test("an address names one of their sites by its id", () => {
  const named = (query: string) =>
    addressedSite(sites, new URLSearchParams(query));
  expect(named("site=1")).toBe(south);
  expect(named("date=2026-12-14&site=2")).toBe(north);
  for (const query of ["", "site=", "site=99", "site=x", "site=0"]) {
    expect(named(query)).toBeNull();
  }
});
