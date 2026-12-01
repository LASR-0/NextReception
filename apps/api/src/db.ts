import { accessSync, constants, existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { ConfigError } from "./config.js";
import { PrismaClient } from "./generated/prisma/client.js";

// The SQLite database, through Prisma's better-sqlite3 adapter, which holds
// one connection for the whole process.
//
// Three settings matter on that connection, and the API refuses to start
// unless all three read back as set:
// - foreign keys on, so a row can't point at one that doesn't exist (SQLite
//   leaves them off unless asked);
// - WAL journal mode, so reads don't wait for a write (it's stored in the
//   file, and keeps two more files beside it);
// - a busy timeout, so a write that meets a lock (the Prisma CLI migrating,
//   a backup) waits for it instead of failing at once.

export type Database = PrismaClient;

export const BUSY_TIMEOUT_MS = 5000;

export interface ConnectionSettings {
  foreignKeys: boolean;
  journalMode: string;
  busyTimeoutMs: number;
}

const EXPECTED: ConnectionSettings = {
  foreignKeys: true,
  journalMode: "wal",
  busyTimeoutMs: BUSY_TIMEOUT_MS,
};

// Before opening: SQLite would otherwise fail later and less clearly (a
// missing volume, or one mounted read-only). Problems name the setting, like
// any bad setting, but never repeat the path.
export function checkDatabaseFile(file: string): void {
  const setting = "DATABASE_FILE";
  const folder = dirname(file);
  try {
    if (!statSync(folder).isDirectory()) throw new Error("not a folder");
    accessSync(folder, constants.W_OK);
  } catch {
    throw new ConfigError([`${setting}'s folder must exist and be writable`]);
  }
  if (!existsSync(file)) return;
  try {
    if (!statSync(file).isFile()) throw new Error("not a file");
    accessSync(file, constants.R_OK | constants.W_OK);
  } catch {
    throw new ConfigError([`${setting} must be a file the API can write`]);
  }
}

export async function openDatabase(file: string): Promise<Database> {
  checkDatabaseFile(file);
  const db = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: file, timeout: BUSY_TIMEOUT_MS }),
  });
  try {
    await db.$executeRawUnsafe("PRAGMA foreign_keys = ON");
    // Answers with the mode now in force, so it's a query.
    await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");

    const settings = await readConnectionSettings(db);
    const wrong = (Object.keys(EXPECTED) as (keyof ConnectionSettings)[])
      .filter((name) => settings[name] !== EXPECTED[name])
      .map((name) => `${name} is ${String(settings[name])}`);
    if (wrong.length > 0) {
      throw new Error(`SQLite didn't apply its settings: ${wrong.join(", ")}`);
    }
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
  return db;
}

// The three settings as SQLite reports them. The adapter returns integers
// as BigInts.
export async function readConnectionSettings(
  db: Database,
): Promise<ConnectionSettings> {
  const [foreignKeys] = await db.$queryRawUnsafe<{ foreign_keys: bigint }[]>(
    "PRAGMA foreign_keys",
  );
  const [journal] = await db.$queryRawUnsafe<{ journal_mode: string }[]>(
    "PRAGMA journal_mode",
  );
  const [busy] = await db.$queryRawUnsafe<{ timeout: bigint }[]>(
    "PRAGMA busy_timeout",
  );
  return {
    foreignKeys: foreignKeys?.foreign_keys === 1n,
    journalMode: journal?.journal_mode ?? "unknown",
    busyTimeoutMs: Number(busy?.timeout ?? -1),
  };
}

// For the health check: whether the database answers a trivial query.
export async function databaseAnswers(db: Database): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
