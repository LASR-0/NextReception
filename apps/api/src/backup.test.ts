import {
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  KEEP,
  backUpDatabase,
  backupFileName,
  checkBackupDir,
  createBackupRunner,
  isBackupDue,
  lastDueTime,
  listBackups,
} from "./backup.js";
import { openDatabase } from "./db.js";
import { type LogFields, createLogger } from "./logger.js";
import { migrateDatabase } from "./migrate.js";
import {
  PRISMA_CLI_TIMEOUT_MS,
  emptyFolder,
  migratedDatabase,
} from "./test-support/database.js";

// The daily backup (D13, D38): when it's due, what it writes, how many it
// keeps, and that a backup can be restored.

const BRISBANE = { hour: 1, timeZone: "Australia/Brisbane" };
const at = (iso: string) => new Date(iso);

describe("when a backup is due", () => {
  test("the last due time is today's set hour, or yesterday's before it", () => {
    // 01:00 in Brisbane (UTC+10, no daylight saving) is 15:00 UTC the day
    // before.
    expect(
      lastDueTime(at("2026-12-02T03:00:00Z"), 1, "Australia/Brisbane"),
    ).toEqual(at("2026-12-01T15:00:00Z"));
    expect(
      lastDueTime(at("2026-12-01T14:59:59Z"), 1, "Australia/Brisbane"),
    ).toEqual(at("2026-11-30T15:00:00Z"));
    expect(
      lastDueTime(at("2026-12-01T15:00:00Z"), 1, "Australia/Brisbane"),
    ).toEqual(at("2026-12-01T15:00:00Z"));
  });

  test("follows daylight saving, and skips an hour that doesn't exist", () => {
    // Sydney is UTC+11 in summer and UTC+10 in winter.
    expect(
      lastDueTime(at("2026-12-02T03:00:00Z"), 1, "Australia/Sydney"),
    ).toEqual(at("2026-12-01T14:00:00Z"));
    expect(
      lastDueTime(at("2026-07-02T03:00:00Z"), 1, "Australia/Sydney"),
    ).toEqual(at("2026-07-01T15:00:00Z"));
    // On 4 Oct 2026 Sydney's clocks jump from 02:00 to 03:00, so a backup
    // set for 02:00 is due at 03:00 (16:00 UTC the day before).
    expect(
      lastDueTime(at("2026-10-04T05:00:00Z"), 2, "Australia/Sydney"),
    ).toEqual(at("2026-10-03T16:00:00Z"));
  });

  test("due with no backup yet, or none since the last due time", () => {
    const now = at("2026-12-02T03:00:00Z"); // 13:00 in Brisbane
    expect(isBackupDue(now, null, BRISBANE)).toBe(true);
    expect(isBackupDue(now, at("2026-12-01T14:00:00Z"), BRISBANE)).toBe(true);
    expect(isBackupDue(now, at("2026-12-01T15:00:05Z"), BRISBANE)).toBe(false);
  });
});

describe("making a backup", () => {
  test("names each backup by when it was made, in UTC", () => {
    expect(backupFileName(at("2026-12-01T15:00:03.456Z"))).toBe(
      "nextreception-20261201T150003Z.db",
    );
  });

  test(
    "copies the committed data into a database that opens, and a restore from it works",
    async () => {
      const { db, file } = await migratedDatabase();
      await db.setting.create({
        data: { key: "BACKUP_PROBE", value: "kept", updatedBy: "test" },
      });
      const dir = emptyFolder();

      const result = await backUpDatabase({
        databaseFile: file,
        dir,
        now: at("2026-12-01T15:00:03Z"),
      });
      await db.$disconnect();

      expect(result).toMatchObject({
        name: "nextreception-20261201T150003Z.db",
        removed: [],
      });
      expect(result.bytes).toBeGreaterThan(0);
      expect(readdirSync(dir)).toEqual([result.name]);

      // Restored: copied to where a database file goes, it has nothing to
      // migrate and the API opens it with the data in it.
      const restored = join(emptyFolder(), "nextreception.db");
      copyFileSync(join(dir, result.name), restored);
      expect(await migrateDatabase(restored)).toEqual({
        ok: true,
        applied: [],
      });
      const reopened = await openDatabase(restored);
      const probe = await reopened.setting.findUnique({
        where: { key: "BACKUP_PROBE" },
      });
      await reopened.$disconnect();
      expect(probe?.value).toBe("kept");
    },
    PRISMA_CLI_TIMEOUT_MS,
  );

  test(`keeps the newest ${String(KEEP)}: the fifteenth removes the oldest`, async () => {
    const { file, close } = await migratedDatabase();
    const dir = emptyFolder();
    writeFileSync(join(dir, "notes.txt"), "not a backup");
    const day = (n: number) =>
      at(`2026-11-${String(n).padStart(2, "0")}T15:00:00Z`);

    for (let n = 1; n <= KEEP; n++) {
      await backUpDatabase({ databaseFile: file, dir, now: day(n) });
    }
    expect(listBackups(dir)).toHaveLength(KEEP);

    const fifteenth = await backUpDatabase({
      databaseFile: file,
      dir,
      now: day(15),
    });
    await close();

    expect(fifteenth.removed).toEqual([backupFileName(day(1))]);
    const names = listBackups(dir).map((backup) => backup.name);
    expect(names).toHaveLength(KEEP);
    expect(names[0]).toBe(backupFileName(day(2)));
    expect(names.at(-1)).toBe(backupFileName(day(15)));
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
  });

  test("removes what an interrupted backup left, and leaves no partial file on failure", async () => {
    const { file, close } = await migratedDatabase();
    const dir = emptyFolder();
    writeFileSync(join(dir, "nextreception-20261130T150000Z.db.partial"), "x");

    await backUpDatabase({
      databaseFile: file,
      dir,
      now: at("2026-12-01T15:00:00Z"),
    });
    expect(readdirSync(dir)).toEqual(["nextreception-20261201T150000Z.db"]);

    // A source that isn't a database: nothing is left behind.
    const notADatabase = join(emptyFolder(), "broken.db");
    writeFileSync(notADatabase, "x".repeat(4096));
    await expect(
      backUpDatabase({
        databaseFile: notADatabase,
        dir,
        now: at("2026-12-02T15:00:00Z"),
      }),
    ).rejects.toThrow();
    await close();
    expect(readdirSync(dir)).toEqual(["nextreception-20261201T150000Z.db"]);
  });

  test("a missing or read-only folder is a configuration problem that doesn't name the path", () => {
    const missing = join(emptyFolder(), "missing");
    expect(() => {
      checkBackupDir(missing);
    }).toThrow("BACKUP_DIR must be a folder the API can write");

    const readOnly = emptyFolder();
    chmodSync(readOnly, 0o555);
    try {
      // Root can write anywhere, so this half only means something as
      // another user.
      if (process.getuid?.() !== 0) {
        expect(() => {
          checkBackupDir(readOnly);
        }).toThrow("BACKUP_DIR must be a folder the API can write");
      }
    } finally {
      chmodSync(readOnly, 0o755);
    }
  });
});

describe("the backup runner", () => {
  function recordingLogger() {
    const lines: (LogFields & { msg: string; level: string })[] = [];
    const logger = createLogger({
      level: "debug",
      write: (line) => {
        lines.push(JSON.parse(line) as (typeof lines)[number]);
      },
    });
    return { logger, lines };
  }

  test("backs up when due, then not again until the next due time", async () => {
    const { file, close } = await migratedDatabase();
    const dir = emptyFolder();
    const { logger, lines } = recordingLogger();
    let now = at("2026-12-02T03:00:00Z");
    const runner = createBackupRunner({
      databaseFile: file,
      backup: { dir, ...BRISBANE },
      logger,
      now: () => now,
    });

    await runner.checkSchedule();
    now = at("2026-12-02T04:00:00Z");
    await runner.checkSchedule();
    expect(listBackups(dir)).toHaveLength(1);

    // Past 01:00 the next day in Brisbane.
    now = at("2026-12-02T15:30:00Z");
    await runner.checkSchedule();
    await close();

    expect(listBackups(dir)).toHaveLength(2);
    expect(lines.map((line) => line.msg)).toEqual([
      "Database backed up",
      "Database backed up",
    ]);
    expect(lines[0]).toMatchObject({
      level: "info",
      file: "nextreception-20261202T030000Z.db",
      removed: 0,
    });
  });

  test("logs a failure as an alert, and tries again at the next check", async () => {
    const dir = emptyFolder();
    const broken = join(emptyFolder(), "broken.db");
    writeFileSync(broken, "x".repeat(4096));
    const { logger, lines } = recordingLogger();
    const runner = createBackupRunner({
      databaseFile: broken,
      backup: { dir, ...BRISBANE },
      logger,
      now: () => at("2026-12-02T03:00:00Z"),
    });

    await runner.checkSchedule();
    await runner.checkSchedule();

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      level: "error",
      msg: "Backup failed",
      alert: "backup_failed",
    });
    expect(readdirSync(dir)).toEqual([]);
  });

  test("raises the admin alert (D92) after each failure, and logs one it can't raise", async () => {
    const broken = join(emptyFolder(), "broken.db");
    writeFileSync(broken, "x".repeat(4096));
    const { logger, lines } = recordingLogger();
    let raised = 0;
    const runner = createBackupRunner({
      databaseFile: broken,
      backup: { dir: emptyFolder(), ...BRISBANE },
      logger,
      onFailed: () => {
        raised += 1;
        return raised === 1
          ? Promise.resolve()
          : Promise.reject(new Error("no database"));
      },
      now: () => at("2026-12-02T03:00:00Z"),
    });

    await runner.checkSchedule();
    await runner.checkSchedule();

    expect(raised).toBe(2);
    expect(lines.map((line) => line.msg)).toEqual([
      "Backup failed",
      "Backup failed",
      "Couldn't raise the alert for a failed backup",
    ]);
  });
});
