import { expect, test } from "vitest";
import { addressForHash } from "./addresses.js";

test("brief 1's #people and #account open their pages' paths", () => {
  expect(addressForHash("#people")).toBe("/people");
  expect(addressForHash("#account")).toBe("/you");
});

test("any other fragment is left alone", () => {
  for (const hash of ["", "#", "#visits", "#People", "#people/1"]) {
    expect(addressForHash(hash)).toBeNull();
  }
});
