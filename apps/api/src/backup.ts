import {
  accessSync,
  constants,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { type BackupConfig, ConfigError } from "./config.js";
import { openDatabase } from "./db.js";
import { PrismaClient } from "./generated/prisma/client.js";
import { type Logger, errorFields } from "./logger.js";

// The daily backup (decisions D13 and D38): a copy of the database in the
// backups folder, made with SQLite's `VACUUM INTO`, keeping the newest 14.
// The server's own backup job takes the files from there.
//
// Each copy is made on a connection of its own, which sees only what was
// committed. On the API's connection it would have to wait for any open
// transaction (db.ts, D39), and requests would wait for it in turn.
//
// A copy is written under a temporary name, checked, then renamed, so the
// server's backup job never takes a half-written file.

export const KEEP = 14;
const PREFIX = "nextreception-";
const SUFFIX = ".db";
const PARTIAL = ".partial";
// nextreception-20261202T010003Z.db: the time it was made, in UTC.
const BACKUP_NAME = /^nextreception-(\d{8}T\d{6}Z)\.db$/;

export function backupFileName(at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll("-", "")
    .replaceAll(":", "");
  return `${PREFIX}${stamp}${SUFFIX}`;
}

export interface Backup {
  name: string;
  at: Date;
}

// The folder's backups, oldest first. Other files are left alone.
export function listBackups(dir: string): Backup[] {
  return readdirSync(dir)
    .map((name) => {
      const stamp = BACKUP_NAME.exec(name)?.[1];
      if (stamp === undefined) return null;
      const iso = stamp.replace(
        /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
        "$1-$2-$3T$4:$5:$6Z",
      );
      return { name, at: new Date(iso) };
    })
    .filter((backup) => backup !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

// The most recent time the backup was due: the set hour today in the time
// zone, or yesterday's if that hour hasn't come yet. On a daylight saving
// day where the hour doesn't exist, the next hour that does.
export function lastDueTime(now: Date, hour: number, timeZone: string): Date {
  const local = Temporal.Instant.fromEpochMilliseconds(
    now.getTime(),
  ).toZonedDateTimeISO(timeZone);
  let due = local.startOfDay().with({ hour });
  if (Temporal.ZonedDateTime.compare(due, local) > 0) {
    due = local.subtract({ days: 1 }).startOfDay().with({ hour });
  }
  return new Date(due.epochMilliseconds);
}

export function isBackupDue(
  now: Date,
  newest: Date | null,
  { hour, timeZone }: Pick<BackupConfig, "hour" | "timeZone">,
): boolean {
  return newest === null || newest < lastDueTime(now, hour, timeZone);
}

// Before the first backup: SQLite would otherwise fail later and less
// clearly. Like DATABASE_FILE's check, the message never repeats the path.
export function checkBackupDir(dir: string): void {
  try {
    if (!statSync(dir).isDirectory()) throw new Error("not a folder");
    accessSync(dir, constants.W_OK);
  } catch {
    throw new ConfigError(["BACKUP_DIR must be a folder the API can write"]);
  }
}

export interface BackupResult {
  name: string;
  bytes: number;
  removed: string[];
}

export async function backUpDatabase({
  databaseFile,
  dir,
  now,
  keep = KEEP,
}: {
  databaseFile: string;
  dir: string;
  now: Date;
  keep?: number;
}): Promise<BackupResult> {
  // Left by a backup that was interrupted.
  for (const name of readdirSync(dir)) {
    if (name.startsWith(PREFIX) && name.endsWith(PARTIAL)) {
      rmSync(join(dir, name), { force: true });
    }
  }

  const name = backupFileName(now);
  const file = join(dir, name);
  const partial = `${file}${PARTIAL}`;
  try {
    const source = await openDatabase(databaseFile);
    try {
      await source.$executeRaw`VACUUM INTO ${partial}`;
    } finally {
      await source.$disconnect();
    }
    await checkCopy(partial);
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }

  const backups = listBackups(dir);
  const removed = backups
    .slice(0, Math.max(0, backups.length - keep))
    .map((backup) => backup.name);
  for (const old of removed) rmSync(join(dir, old), { force: true });

  return { name, bytes: statSync(file).size, removed };
}

// The copy opens as a database and SQLite finds nothing wrong in it. Opened
// as it is, without the API's settings, so the check changes nothing in it.
async function checkCopy(file: string): Promise<void> {
  const copy = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: file }),
  });
  try {
    const rows = await copy.$queryRaw<
      { quick_check: string }[]
    >`PRAGMA quick_check`;
    const problems = rows
      .map((row) => row.quick_check)
      .filter((r) => r !== "ok");
    if (rows.length === 0 || problems.length > 0) {
      throw new Error(`The copy failed SQLite's check: ${problems.join("; ")}`);
    }
  } finally {
    await copy.$disconnect();
  }
}

// Runs the backup on a schedule: a check every hour (and once at startup)
// makes one when the newest backup is older than the last time one was due.
// So a backup missed while the API was down is made at the next check. A
// failure is logged as an alert (D34), emailed to the admins within D92's
// limits (onFailed), and tried again at the next check.
// What's on disk is the only state, so it survives a restart.

export const CHECK_EVERY_MS = 60 * 60 * 1000;

export interface BackupRunnerOptions {
  databaseFile: string;
  backup: BackupConfig;
  logger: Logger;
  // After a backup fails and is logged: the admin alert (D92).
  onFailed?: () => Promise<void>;
  now?: () => Date;
}

export function createBackupRunner({
  databaseFile,
  backup,
  logger,
  onFailed = () => Promise.resolve(),
  now = () => new Date(),
}: BackupRunnerOptions) {
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;

  async function raiseAlert(): Promise<void> {
    try {
      await onFailed();
    } catch (error) {
      logger.error(
        "Couldn't raise the alert for a failed backup",
        errorFields(error),
      );
    }
  }

  async function run(): Promise<void> {
    const started = now();
    try {
      const result = await backUpDatabase({
        databaseFile,
        dir: backup.dir,
        now: started,
      });
      logger.info("Database backed up", {
        file: result.name,
        bytes: result.bytes,
        removed: result.removed.length,
        durationMs: now().getTime() - started.getTime(),
      });
    } catch (error) {
      logger.error("Backup failed", {
        alert: "backup_failed",
        ...errorFields(error),
      });
      await raiseAlert();
    }
  }

  // The schedule's check; also run once at startup.
  async function checkSchedule(): Promise<void> {
    if (running !== null) return;
    try {
      const newest = listBackups(backup.dir).at(-1)?.at ?? null;
      if (!isBackupDue(now(), newest, backup)) return;
    } catch (error) {
      logger.error("Backup failed", {
        alert: "backup_failed",
        ...errorFields(error),
      });
      await raiseAlert();
      return;
    }
    running = run().finally(() => {
      running = null;
    });
    await running;
  }

  return {
    checkSchedule,
    startSchedule: () => {
      void checkSchedule();
      timer = setInterval(() => void checkSchedule(), CHECK_EVERY_MS);
      timer.unref();
    },
    // For shutdown: no more scheduled backups, and a running one finishes.
    stop: async () => {
      if (timer !== null) clearInterval(timer);
      await running;
    },
  };
}

export type BackupRunner = ReturnType<typeof createBackupRunner>;
