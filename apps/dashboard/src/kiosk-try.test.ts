import type { KioskButton, KioskField } from "@nextreception/contract";
import { describe, expect, test } from "vitest";
import {
  type AskingButton,
  askedFields,
  checkTyped,
  dispatchCourier,
  initials,
  searchHosts,
  shortName,
  visitOf,
} from "./kiosk-try.js";
import { aPerson } from "./test/people.js";

// Trying the kiosk's rules: the questions asked, answers checked as the
// API checks them, the host search, and what a visit says. Invented
// people, departments and couriers.

const field = (
  id: number,
  type: Exclude<KioskField["type"], "CHOICE">,
  required = true,
): KioskField => ({
  id,
  type,
  title: `Question ${String(id)}`,
  placeholder: null,
  required,
});

const freight = {
  id: 1,
  name: "Example Freight",
  routing: "DISPATCH" as const,
};
const parcels = {
  id: 2,
  name: "Example Parcels",
  routing: "RECIPIENT" as const,
};

const delivery: Extract<KioskButton, { type: "DELIVERY" }> = {
  type: "DELIVERY",
  id: 5,
  label: "Deliveries",
  description: "Drop off a parcel",
  thanksHeader: "Thanks",
  thanksBody: "Someone will meet you.",
  returningVisitors: false,
  fields: [field(1, "COURIER"), field(2, "HOST"), field(3, "FULL_NAME")],
  couriers: [freight, parcels],
  hostScope: "PEOPLE",
  deliveryDirections: "Round the back, to the roller door.",
};

const meeting: AskingButton = {
  type: "CHECK_IN",
  id: 6,
  label: "Here for a meeting",
  description: "Find who you're seeing",
  thanksHeader: "Thanks",
  thanksBody: "Your host is on their way.",
  returningVisitors: false,
  fields: [field(10, "FULL_NAME"), field(11, "HOST")],
  hostScope: "BOTH",
};

describe("askedFields", () => {
  test("a delivery asks who it's for only after a courier that goes to them", () => {
    const ids = (answers: Parameters<typeof askedFields>[1]) =>
      askedFields(delivery, answers).map((f) => f.id);
    expect(ids({})).toEqual([1, 3]);
    expect(ids({ 1: { kind: "courier", courier: freight } })).toEqual([1, 3]);
    expect(ids({ 1: { kind: "courier", courier: parcels } })).toEqual([
      1, 2, 3,
    ]);
  });

  test("any other button asks every question", () => {
    expect(askedFields(meeting, {}).map((f) => f.id)).toEqual([10, 11]);
  });
});

describe("checkTyped", () => {
  test("takes an answer the API takes, trimmed", () => {
    expect(checkTyped(field(1, "FULL_NAME"), "  Pat Example ")).toEqual({
      value: "Pat Example",
    });
    expect(checkTyped(field(1, "PHONE"), "(07) 5550 1234")).toEqual({
      value: "(07) 5550 1234",
    });
    expect(checkTyped(field(1, "NUMBER"), "12")).toEqual({ value: "12" });
  });

  test("refuses one the API refuses, with its words", () => {
    expect(checkTyped(field(1, "EMAIL"), "not an address")).toEqual({
      problem: "This isn't an email address.",
    });
    expect(checkTyped(field(1, "PHONE"), "12")).toEqual({
      problem:
        "A phone number is 6 to 15 digits, with spaces, brackets, dashes or a leading + if you like.",
    });
    expect(checkTyped(field(1, "NUMBER"), "twelve")).toEqual({
      problem: "This needs a number.",
    });
  });

  test("an empty answer skips a question that can be, and not one that must be answered", () => {
    expect(checkTyped(field(1, "COMPANY", false), "  ")).toEqual({
      value: null,
    });
    expect(checkTyped(field(1, "COMPANY"), "")).toEqual({
      problem: "This one needs an answer.",
    });
  });
});

describe("searchHosts", () => {
  const people = [
    aPerson({
      name: "Sam Example",
      jobTitle: "Fitter",
      departmentName: "Workshop",
    }),
    aPerson({ name: "Zoë Sample", jobTitle: "", departmentName: "Office" }),
    aPerson({ name: "Sam Gone", isActive: false }),
  ];
  const departments = [{ id: 1, name: "Sample Testing" }];

  test("waits for two letters", () => {
    expect(searchHosts("s", "BOTH", people, departments)).toBeNull();
  });

  test("finds active people by every word, case and accents ignored, then departments", () => {
    expect(searchHosts("zoe", "BOTH", people, departments)).toEqual([
      expect.objectContaining({
        kind: "PERSON",
        name: "Zoë Sample",
        detail: "Office",
      }),
    ]);
    expect(
      searchHosts("sam", "BOTH", people, departments)?.map((h) => h.name),
    ).toEqual(["Sam Example", "Zoë Sample", "Sample Testing"]);
    expect(
      searchHosts("sam ex", "BOTH", people, departments)?.map((h) => h.name),
    ).toEqual(["Sam Example"]);
  });

  test("keeps to who the question can pick", () => {
    expect(
      searchHosts("sam", "PEOPLE", people, departments)?.map((h) => h.kind),
    ).toEqual(["PERSON", "PERSON"]);
    expect(
      searchHosts("sam", "DEPARTMENTS", people, departments)?.map(
        (h) => h.kind,
      ),
    ).toEqual(["DEPARTMENT"]);
  });

  test("shows at most as many as the kiosk", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      aPerson({ name: `Person ${String(i)} Example` }),
    );
    expect(searchHosts("example", "PEOPLE", many, [])).toHaveLength(20);
  });
});

test("names a visitor as the kiosk shows them", () => {
  expect(shortName("Pat Mary Example")).toBe("Pat E.");
  expect(shortName("Pat")).toBe("Pat");
  expect(shortName("  ")).toBe("Visitor");
  expect(initials("Pat E.")).toBe("PE");
});

test("a visit goes to who was picked, or the button's own people", () => {
  expect(
    visitOf(meeting, {
      10: { kind: "typed", value: "Pat Example" },
      11: {
        kind: "host",
        pick: { kind: "DEPARTMENT", id: 1, name: "Sample Testing" },
      },
    }),
  ).toEqual({ shortName: "Pat E.", hostName: "Sample Testing" });
  const toDispatch = { 1: { kind: "courier" as const, courier: freight } };
  expect(visitOf(delivery, toDispatch)).toEqual({
    shortName: "Visitor",
    hostName: "Deliveries",
  });
  expect(dispatchCourier(delivery, toDispatch)).toEqual(freight);
  expect(
    dispatchCourier(delivery, { 1: { kind: "courier", courier: parcels } }),
  ).toBeNull();
});
