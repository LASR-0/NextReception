import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { type Database, openDatabase } from "../db.js";

// Fresh databases for tests, built from the committed migrations the way the
// container will build its own: `prisma migrate deploy` on an empty file.
// That runs once per test file, into a template; each database after that
// is a copy, so a test file can have as many as it likes.

const apiDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaCli = join(apiDir, "node_modules", ".bin", "prisma");

const dir = mkdtempSync(join(tmpdir(), "nextreception-test-db-"));
// Vitest loads this module afresh for each test file, so the folder (and
// the template in it) belongs to one file and goes when that file is done.
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
let template: string | undefined;
let count = 0;

// Runs the Prisma CLI from apps/api with DATABASE_FILE set: its exit status
// and what it printed.
export function prisma(args: string[], databaseFile: string) {
  const result = spawnSync(prismaCli, args, {
    cwd: apiDir,
    env: {
      ...process.env,
      DATABASE_FILE: databaseFile,
      CHECKPOINT_DISABLE: "1",
    },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

// The same, for commands that must succeed; returns what it printed.
export function runPrisma(args: string[], databaseFile: string): string {
  const { status, stdout, stderr } = prisma(args, databaseFile);
  if (status !== 0) {
    throw new Error(`prisma ${args.join(" ")} failed:\n${stderr}`);
  }
  return stdout;
}

function migratedTemplate(): string {
  if (template === undefined) {
    const file = join(dir, "template.db");
    runPrisma(["migrate", "deploy"], file);
    template = file;
  }
  return template;
}

export interface TestDatabase {
  db: Database;
  file: string;
  close: () => Promise<void>;
}

export async function migratedDatabase(): Promise<TestDatabase> {
  count += 1;
  const file = join(dir, `test-${String(count)}.db`);
  copyFileSync(migratedTemplate(), file);
  const db = await openDatabase(file);
  return {
    db,
    file,
    close: async () => {
      await db.$disconnect();
      rmSync(file, { force: true });
      rmSync(`${file}-wal`, { force: true });
      rmSync(`${file}-shm`, { force: true });
    },
  };
}

// For tests that run the Prisma CLI themselves: it can take several
// seconds when many test files start it at once.
export const PRISMA_CLI_TIMEOUT_MS = 30_000;

// A fresh empty folder for tests that want their own database files.
export function emptyFolder(): string {
  return mkdtempSync(join(dir, "folder-"));
}
