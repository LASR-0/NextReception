import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { ConfigError } from "./config.js";
import {
  BUSY_TIMEOUT_MS,
  type Database,
  checkDatabaseFile,
  databaseAnswers,
  openDatabase,
  readConnectionSettings,
} from "./db.js";

// Real SQLite files in a temporary folder: these tests also prove the stack
// runs here, Prisma 7's client and adapter on better-sqlite3 13.2.0, which
// the workspace forces in place of the 12.x the adapter asks for (D27).

const dir = mkdtempSync(join(tmpdir(), "nextreception-db-"));
const opened: Database[] = [];
afterAll(async () => {
  await Promise.all(opened.map((db) => db.$disconnect()));
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

async function open(name: string) {
  const db = await openDatabase(join(dir, name));
  opened.push(db);
  return db;
}

function problemsChecking(file: string): string[] {
  try {
    checkDatabaseFile(file);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  return [];
}

// Running as root ignores file permissions, so those tests can't fail there.
const asRoot = process.getuid?.() === 0;

describe("openDatabase", () => {
  test("creates the file, with foreign keys, WAL and a busy timeout", async () => {
    const db = await open("new.db");
    expect(existsSync(join(dir, "new.db"))).toBe(true);
    expect(await readConnectionSettings(db)).toEqual({
      foreignKeys: true,
      journalMode: "wal",
      busyTimeoutMs: BUSY_TIMEOUT_MS,
    });
    // WAL keeps its log beside the file from the first write.
    await db.$executeRaw`CREATE TABLE probe (id INTEGER PRIMARY KEY)`;
    expect(existsSync(join(dir, "new.db-wal"))).toBe(true);
  });

  test("enforces foreign keys, not just reports them", async () => {
    const db = await open("foreign-keys.db");
    await db.$executeRaw`CREATE TABLE parent (id INTEGER PRIMARY KEY)`;
    await db.$executeRaw`CREATE TABLE child (id INTEGER PRIMARY KEY, parentId INTEGER NOT NULL REFERENCES parent (id))`;
    await expect(
      db.$executeRaw`INSERT INTO child (parentId) VALUES (${42})`,
    ).rejects.toThrow();
  });

  test("writes, reads back and rolls back a failed transaction", async () => {
    const db = await open("transactions.db");
    await db.$transaction([
      db.$executeRaw`CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`,
      db.$executeRaw`INSERT INTO probe (name) VALUES (${"Example"})`,
    ]);
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO probe (name) VALUES (${"Kept out"})`;
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await db.$queryRaw`SELECT id, name FROM probe`).toEqual([
      { id: 1, name: "Example" },
    ]);
  });

  test("reopens an existing database, keeping its data", async () => {
    const file = "reopen.db";
    const first = await open(file);
    await first.$executeRaw`CREATE TABLE kept (id INTEGER PRIMARY KEY)`;
    await first.$disconnect();
    const second = await open(file);
    // Raw COUNT(*) comes back as a BigInt.
    expect(
      await second.$queryRaw`SELECT COUNT(*) AS count FROM sqlite_master WHERE name = ${"kept"}`,
    ).toEqual([{ count: 1n }]);
  });

  test("refuses a file that isn't a database", async () => {
    writeFileSync(join(dir, "not-a-database.db"), "x".repeat(4096));
    await expect(
      openDatabase(join(dir, "not-a-database.db")),
    ).rejects.toThrow();
  });
});

// Decision D39: the adapter runs a query sent from outside a transaction
// inside whichever transaction is open. The gate makes it wait instead.
describe("queries outside a transaction", () => {
  const pause = (ms: number) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  const names = async (db: Database) =>
    (
      await db.$queryRaw<{ name: string }[]>`SELECT name FROM probe ORDER BY id`
    ).map((row) => row.name);

  test("wait for an open transaction, so a write survives its rollback", async () => {
    const db = await open("gate-write.db");
    await db.$executeRaw`CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
    const order: string[] = [];
    let outside: Promise<unknown> = Promise.resolve();

    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO probe (name) VALUES (${"Rolled back"})`;
        outside =
          db.$executeRaw`INSERT INTO probe (name) VALUES (${"Outside"})`.then(
            () => order.push("outside write"),
          );
        await pause(100);
        order.push("transaction ends");
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    await outside;

    expect(order).toEqual(["transaction ends", "outside write"]);
    expect(await names(db)).toEqual(["Outside"]);
  });

  test("never read what a transaction hasn't committed", async () => {
    const db = await open("gate-read.db");
    await db.$executeRaw`CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
    let seen: Promise<string[]> = Promise.resolve([]);

    await db.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO probe (name) VALUES (${"Committed"})`;
      seen = names(db);
      await pause(50);
      await tx.$executeRaw`INSERT INTO probe (name) VALUES (${"Also committed"})`;
    });

    // Not half of the transaction: all of it, once it had committed.
    expect(await seen).toEqual(["Committed", "Also committed"]);
  });

  test("still run at once when no transaction is open, and transactions still queue", async () => {
    const db = await open("gate-mixed.db");
    await db.$executeRaw`CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;

    await Promise.all([
      db.$transaction(async (tx) => {
        await pause(20);
        await tx.$executeRaw`INSERT INTO probe (name) VALUES (${"First"})`;
      }),
      db.$executeRaw`INSERT INTO probe (name) VALUES (${"Outside"})`,
      db.$transaction([
        db.$executeRaw`INSERT INTO probe (name) VALUES (${"Batch"})`,
      ]),
    ]);

    expect((await names(db)).sort()).toEqual(["Batch", "First", "Outside"]);
  });
});

describe("checkDatabaseFile", () => {
  test("accepts a new file in a writable folder", () => {
    expect(problemsChecking(join(dir, "fresh.db"))).toEqual([]);
  });

  test("refuses a folder that doesn't exist, without naming it", () => {
    const missing = join(dir, "no-such-folder", "app.db");
    const problems = problemsChecking(missing);
    expect(problems).toEqual([
      "DATABASE_FILE's folder must exist and be writable",
    ]);
    expect(problems.join()).not.toContain(dir);
  });

  test("refuses a path whose folder is a file", () => {
    writeFileSync(join(dir, "plain-file"), "");
    expect(problemsChecking(join(dir, "plain-file", "app.db"))).toEqual([
      "DATABASE_FILE's folder must exist and be writable",
    ]);
  });

  test("refuses a path that is a folder", () => {
    mkdirSync(join(dir, "a-folder.db"));
    expect(problemsChecking(join(dir, "a-folder.db"))).toEqual([
      "DATABASE_FILE must be a file the API can write",
    ]);
  });

  test.skipIf(asRoot)("refuses a read-only folder", () => {
    const readOnly = join(dir, "read-only");
    mkdirSync(readOnly);
    chmodSync(readOnly, 0o500);
    expect(problemsChecking(join(readOnly, "app.db"))).toEqual([
      "DATABASE_FILE's folder must exist and be writable",
    ]);
    chmodSync(readOnly, 0o700);
  });

  test.skipIf(asRoot)("refuses a read-only file", () => {
    const file = join(dir, "read-only.db");
    writeFileSync(file, "");
    chmodSync(file, 0o400);
    expect(problemsChecking(file)).toEqual([
      "DATABASE_FILE must be a file the API can write",
    ]);
    chmodSync(file, 0o600);
  });
});

describe("databaseAnswers", () => {
  test("is true for an open database", async () => {
    expect(await databaseAnswers(await open("health.db"))).toBe(true);
  });
});
