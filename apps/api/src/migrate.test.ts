import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { openDatabase } from "./db.js";
import { cliEnvironment, failureReason, migrateDatabase } from "./migrate.js";
import { PRISMA_CLI_TIMEOUT_MS, emptyFolder } from "./test-support/database.js";

// Migrating at start (D35): an empty volume gets every committed migration,
// a second start has nothing to do, and a failure says why without the
// database's path.

const committed = readdirSync(
  fileURLToPath(new URL("../prisma/migrations", import.meta.url)),
  { withFileTypes: true },
)
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

test(
  "a new database gets every committed migration, in order, and a second run has nothing to do",
  async () => {
    const file = join(emptyFolder(), "nextreception.db");

    expect(await migrateDatabase(file)).toEqual({
      ok: true,
      applied: committed,
    });
    expect(await migrateDatabase(file)).toEqual({ ok: true, applied: [] });

    // And the API can open what it built.
    const db = await openDatabase(file);
    await db.$disconnect();
  },
  PRISMA_CLI_TIMEOUT_MS,
);

test(
  "a file that isn't a database fails, saying why but not where",
  async () => {
    const file = join(emptyFolder(), "nextreception.db");
    writeFileSync(file, "x".repeat(4096));

    const result = await migrateDatabase(file);

    expect(result).toMatchObject({ ok: false, exitCode: 1 });
    if (result.ok) return;
    expect(result.reason).toContain("file is not a database");
    expect(result.reason).not.toContain(file);
  },
  PRISMA_CLI_TIMEOUT_MS,
);

test("the CLI gets only what it needs, never the API's secrets", () => {
  const env = cliEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/home/nonroot",
      PRISMA_SCHEMA_ENGINE_BINARY: "/app/engines/schema-engine",
      HRT_API_KEY: "a".repeat(40),
      PROXY_SECRET: "b".repeat(40),
      DATABASE_FILE: "/elsewhere.db",
      CHECKPOINT_DISABLE: "0",
    },
    "/data/nextreception.db",
  );

  expect(env).toEqual({
    PATH: "/usr/bin",
    HOME: "/home/nonroot",
    PRISMA_SCHEMA_ENGINE_BINARY: "/app/engines/schema-engine",
    DATABASE_FILE: "/data/nextreception.db",
    CHECKPOINT_DISABLE: "1",
  });
});

test("the reason is Prisma's error on one line, without its backtrace", () => {
  const stderr = [
    "Loaded Prisma config from prisma.config.ts.",
    "",
    "Error: P3009",
    "",
    "migrate found failed migrations in the target database at /data/x.db.",
    "   0: schema_core::state::ApplyMigrations",
    "           at schema-engine/core/src/state.rs:255",
  ].join("\n");

  expect(failureReason(stderr, 1, "/data/x.db")).toBe(
    "Error: P3009 migrate found failed migrations in the target database at DATABASE_FILE.",
  );
  expect(failureReason("Killed\n", 137, "/data/x.db")).toBe(
    "Prisma exited with status 137",
  );
});
