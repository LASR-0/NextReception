import { defineConfig } from "vitest/config";

// One test run for the whole workspace. The dashboard gets its own browser
// environment when it has components to test (work package C).
export default defineConfig({
  test: {
    include: ["{apps,packages}/*/src/**/*.test.ts"],
    // Only while the packages are empty stubs. Remove in work package B, so
    // a run that finds no tests fails instead of passing.
    passWithNoTests: true,
  },
});
