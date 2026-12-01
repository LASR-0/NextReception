import { join } from "node:path";
import { expect, test } from "vitest";
import {
  PRISMA_CLI_TIMEOUT_MS,
  emptyFolder,
  prisma,
} from "./test-support/database.js";

// The drift check: the committed migrations must build exactly what
// schema.prisma describes, or a deploy would leave the database short of
// what the code expects. Fixing a failure: run
// `pnpm --filter @nextreception/api db:new-migration <name>` and commit the
// new migration.
//
// `prisma migrate diff` needs DATABASE_FILE set even though it never opens
// it (it works in a shadow database in memory). Without it, Prisma 7 prints
// nothing and exits 0, as if nothing differed, so the second test checks the
// comparison really runs.

const SCHEMA = "prisma/schema.prisma";
const MIGRATIONS = "prisma/migrations";
const unopened = () => join(emptyFolder(), "never-created.db");

test(
  "the committed migrations match schema.prisma",
  () => {
    const { status, stdout, stderr } = prisma(
      [
        "migrate",
        "diff",
        "--from-migrations",
        MIGRATIONS,
        "--to-schema",
        SCHEMA,
        "--script",
        "--exit-code",
      ],
      unopened(),
    );
    expect(
      { status, stderr: status === 1 ? stderr : "" },
      `schema.prisma has changes no migration makes. Run \`pnpm --filter @nextreception/api db:new-migration <name>\` and commit it. The missing SQL:\n${stdout}`,
    ).toEqual({ status: 0, stderr: "" });
  },
  PRISMA_CLI_TIMEOUT_MS,
);

test(
  "the comparison really runs: from nothing, it builds every table",
  () => {
    const { status, stdout } = prisma(
      [
        "migrate",
        "diff",
        "--from-empty",
        "--to-schema",
        SCHEMA,
        "--script",
        "--exit-code",
      ],
      unopened(),
    );
    expect(status).toBe(2);
    for (const table of ["Person", "Setting", "AuditEvent"]) {
      expect(stdout).toContain(`CREATE TABLE "${table}"`);
    }
  },
  PRISMA_CLI_TIMEOUT_MS,
);
