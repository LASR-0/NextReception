import { defineConfig } from "vitest/config";

// One test run for the whole workspace. The dashboard gets its own browser
// environment when it has components to test.
export default defineConfig({
  test: {
    include: ["{apps,packages}/*/src/**/*.test.ts"],
    // Setup hooks build test databases with the Prisma CLI, which can take
    // several seconds when many test files start it at once.
    hookTimeout: 30_000,
    // The whole run keeps every core busy, and a test that takes a second
    // alone (a whole visit, a run of backups) then passed Vitest's 5
    // seconds now and then.
    testTimeout: 15_000,
  },
});
