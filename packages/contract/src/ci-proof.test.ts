// Throwaway: proves CI fails on a failing test. Never merged.
import { expect, test } from "vitest";

test("CI fails when a test fails", () => {
  expect(1 + 1).toBe(3);
});
