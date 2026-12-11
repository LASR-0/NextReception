import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseClient } from "./db.js";

// Brings a database up to date with the committed migrations, using the
// Prisma CLI's `migrate deploy`, as the container does before the API
// serves (decision D35). It applies only migrations not yet recorded in the
// database, so a second run has nothing to do; it never resets anything.
//
// The CLI runs as a child process from apps/api (or /app in the image),
// where prisma.config.ts names the schema and migrations folder. Its output
// is kept, not passed on: it repeats the database's path, which the API's
// own messages never do. What matters from it is returned instead.

const apiDir = fileURLToPath(new URL("../", import.meta.url));
// The committed migrations, in apps/api, or /app in the image.
export const MIGRATIONS_DIR = join(apiDir, "prisma", "migrations");
const require = createRequire(import.meta.url);
const prismaPackage = require.resolve("prisma/package.json");
const { bin } = require(prismaPackage) as { bin: { prisma: string } };
const prismaCli = join(dirname(prismaPackage), bin.prisma);

// The CLI is third-party code: it gets only what it needs to find its
// engine and cache, never the HRT key, the proxy secret or other settings.
const PASSED_ON = new Set(["PATH", "HOME", "TMPDIR", "XDG_CACHE_HOME"]);

export function cliEnvironment(
  env: NodeJS.ProcessEnv,
  databaseFile: string,
): NodeJS.ProcessEnv {
  const passed: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (PASSED_ON.has(name) || name.startsWith("PRISMA_")) passed[name] = value;
  }
  // No update check (it phones Prisma's servers).
  return { ...passed, DATABASE_FILE: databaseFile, CHECKPOINT_DISABLE: "1" };
}

export type MigrationResult =
  | { ok: true; applied: string[] }
  | { ok: false; exitCode: number | null; reason: string };

const MAX_REASON_LENGTH = 1000;

// Asynchronous, so the process can still notice a stop request (a signal)
// while the CLI runs; see start.ts.
export function migrateDatabase(
  databaseFile: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<MigrationResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: apiDir,
      env: cliEnvironment(env, databaseFile),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    // The CLI couldn't be started at all. ("close" may follow; the first
    // answer stands.)
    child.on("error", (error) => {
      resolve({ ok: false, exitCode: null, reason: error.message });
    });
    child.on("close", (exitCode) => {
      if (exitCode !== 0) {
        resolve({
          ok: false,
          exitCode,
          reason: failureReason(stderr, exitCode, databaseFile),
        });
        return;
      }
      const applied = [...stdout.matchAll(/^Applying migration `([^`]+)`$/gm)]
        .map((match) => match[1])
        .filter((name) => name !== undefined);
      resolve({ ok: true, applied });
    });
  });
}

// Prisma's error, from its "Error:" line up to the engine's backtrace (lines
// like "   0: schema_core::…"), on one line, with the database's path
// replaced.
export function failureReason(
  stderr: string,
  exitCode: number | null,
  databaseFile: string,
): string {
  const lines = stderr.split("\n");
  const start = lines.findIndex((line) => line.startsWith("Error:"));
  if (start === -1) {
    return `Prisma exited with status ${String(exitCode)}`;
  }
  const kept: string[] = [];
  for (const line of lines.slice(start)) {
    if (/^\s+\d+: /.test(line)) break;
    if (line.trim() !== "") kept.push(line.trim());
  }
  return kept
    .join(" ")
    .replaceAll(databaseFile, "DATABASE_FILE")
    .slice(0, MAX_REASON_LENGTH);
}

// The committed migrations a database hasn't finished applying, in order:
// checked when the API starts, so a database left behind stops it there,
// with the command to run, rather than failing part-way on a missing table.
// One that failed or was rolled back counts as not applied. A migration the
// database has and the folder doesn't (after going back to an older
// version) is no concern here.
export async function pendingMigrations(
  client: DatabaseClient,
  dir: string = MIGRATIONS_DIR,
): Promise<string[]> {
  const committed = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const table = await client.$queryRaw<{ name: string }[]>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = '_prisma_migrations'`;
  if (table.length === 0) return committed;
  const rows = await client.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  const applied = new Set(rows.map((row) => row.migration_name));
  return committed.filter((name) => !applied.has(name));
}
