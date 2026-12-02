import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

export function migrateDatabase(
  databaseFile: string,
  env: NodeJS.ProcessEnv = process.env,
): MigrationResult {
  const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: apiDir,
    env: cliEnvironment(env, databaseFile),
    encoding: "utf8",
  });
  if (result.error) {
    return { ok: false, exitCode: null, reason: result.error.message };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      exitCode: result.status,
      reason: failureReason(result.stderr, result.status, databaseFile),
    };
  }
  const applied = [
    ...result.stdout.matchAll(/^Applying migration `([^`]+)`$/gm),
  ]
    .map((match) => match[1])
    .filter((name) => name !== undefined);
  return { ok: true, applied };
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
