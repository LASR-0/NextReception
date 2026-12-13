import { defineConfig } from "vitest/config";

// One test run for the whole workspace, in two parts: the code that runs in
// Node, and the dashboard's components (*.test.tsx), rendered into
// happy-dom with Testing Library (D111).
export default defineConfig({
  test: {
    // Setup hooks build test databases with the Prisma CLI, which can take
    // several seconds when many test files start it at once.
    hookTimeout: 30_000,
    // The whole run keeps every core busy, and a test that takes a second
    // alone (a whole visit, a run of backups) then passed Vitest's 5
    // seconds now and then.
    testTimeout: 15_000,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["{apps,packages}/*/src/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dashboard",
          include: ["apps/dashboard/src/**/*.test.tsx"],
          environment: "happy-dom",
          setupFiles: ["apps/dashboard/src/test/setup.ts"],
          // Primer's built files import their own CSS, which Node can't
          // load: Vite processes them instead, as it does in the build.
          server: { deps: { inline: [/@primer\/react/] } },
        },
      },
    ],
  },
});
