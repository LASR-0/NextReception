import type { HrtSyncStatus } from "@nextreception/contract";
import { SYSTEM_ACTOR } from "../audit.js";
import type { Database } from "../db.js";
import { type Logger, errorFields } from "../logger.js";
import { readSetting } from "../settings.js";
import type { HrtClient } from "./client.js";
import { runHrtSync } from "./sync.js";

// Runs the HRT sync: one at a time, on demand ("Sync now") and on a schedule.
//
// The schedule (decision D29): a check every hour runs a sync when the last
// successful one is over 24 hours old, or there has never been one. So the
// API syncs at startup if a day has passed, then daily, and a restart never
// skips a day. After a failed attempt the check waits 6 hours before trying
// again, so a lasting problem (a bad key, a state not in the map) doesn't
// spend the key's daily allowance.
//
// Only "is one running" lives in memory. How the last run went comes from
// the audit log, so it survives a restart.

const HOUR = 60 * 60 * 1000;
export const SYNC_EVERY_MS = 24 * HOUR;
export const RETRY_AFTER_MS = 6 * HOUR;
export const CHECK_EVERY_MS = HOUR;

export interface SyncRunnerOptions {
  db: Database;
  client: HrtClient;
  logger: Logger;
  // After a sync fails (its own line and audit event already written): the
  // admin alert (D92).
  onFailed?: (failure: { reason: string; message: string }) => Promise<void>;
  now?: () => Date;
}

export function createSyncRunner({
  db,
  client,
  logger,
  onFailed = () => Promise.resolve(),
  now = () => new Date(),
}: SyncRunnerOptions) {
  let running: { since: Date; done: Promise<void> } | null = null;
  let lastAttemptAt: Date | null = null;
  let timer: NodeJS.Timeout | null = null;

  // Starts a sync in the background, unless one is already running.
  function runNow(actor: string = SYSTEM_ACTOR): boolean {
    if (running !== null) return false;
    const since = now();
    lastAttemptAt = since;
    const done = runHrtSync({ db, client, logger, now, actor })
      // runHrtSync records its own failures; this only catches a bug.
      .then(
        (outcome) =>
          outcome.ok
            ? undefined
            : onFailed({ reason: outcome.reason, message: outcome.message }),
        (error: unknown) => {
          logger.error("HRT sync stopped unexpectedly", errorFields(error));
        },
      )
      .catch((error: unknown) => {
        logger.error(
          "Couldn't raise the alert for a failed HRT sync",
          errorFields(error),
        );
      })
      .finally(() => {
        running = null;
      });
    running = { since, done };
    return true;
  }

  async function lastSucceededAt(): Promise<Date | null> {
    const value = await readSetting(db, "HRT_LAST_SYNC_SUCCEEDED_AT");
    return value === "" ? null : new Date(value);
  }

  // The schedule's check; also run once at startup.
  async function checkSchedule(): Promise<void> {
    try {
      if (running !== null) return;
      const at = now().getTime();
      const succeeded = await lastSucceededAt();
      const due =
        succeeded === null || at - succeeded.getTime() >= SYNC_EVERY_MS;
      const resting =
        lastAttemptAt !== null && at - lastAttemptAt.getTime() < RETRY_AFTER_MS;
      if (due && !resting) runNow();
    } catch (error) {
      logger.error("Couldn't check the HRT sync schedule", errorFields(error));
    }
  }

  async function status(): Promise<HrtSyncStatus> {
    const last = await db.auditEvent.findFirst({
      where: { action: { in: ["hrt.sync.succeeded", "hrt.sync.failed"] } },
      orderBy: { id: "desc" },
    });
    const succeeded = await lastSucceededAt();
    return {
      running: running !== null,
      runningSince: running?.since.toISOString() ?? null,
      lastSucceededAt: succeeded?.toISOString() ?? null,
      lastRun:
        last === null
          ? null
          : {
              at: last.at.toISOString(),
              succeeded: last.action === "hrt.sync.succeeded",
              by: last.actor,
              summary: last.summary,
            },
    };
  }

  return {
    runNow,
    status,
    checkSchedule,
    // Resolves when no sync is running.
    idle: async () => {
      await running?.done;
    },
    startSchedule: () => {
      void checkSchedule();
      timer = setInterval(() => void checkSchedule(), CHECK_EVERY_MS);
      timer.unref();
    },
    // For shutdown: no more scheduled runs, and any running sync finishes
    // (or rolls back) before the database closes.
    stop: async () => {
      if (timer !== null) clearInterval(timer);
      await running?.done;
    },
  };
}

export type SyncRunner = ReturnType<typeof createSyncRunner>;
