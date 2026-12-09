import { describe, expect, test } from "vitest";
import { shortHostName, shortName } from "./names.js";

describe("shortName", () => {
  test("gives the first word and the last word's initial", () => {
    expect(shortName("Sam Visitor")).toBe("Sam V.");
    expect(shortName("  robin  van der berg ")).toBe("robin B.");
    expect(shortName("Zoë Ångström")).toBe("Zoë Å.");
    expect(shortName("Cher")).toBe("Cher");
  });
});

describe("shortHostName", () => {
  test("shortens a person, keeps a department whole, and has none for a button's own people", () => {
    expect(
      shortHostName({ hostName: "Alex Example", hostDepartmentId: null }),
    ).toBe("Alex E.");
    expect(
      shortHostName({ hostName: "Customer Service", hostDepartmentId: 4 }),
    ).toBe("Customer Service");
    expect(
      shortHostName({ hostName: null, hostDepartmentId: null }),
    ).toBeNull();
  });
});
