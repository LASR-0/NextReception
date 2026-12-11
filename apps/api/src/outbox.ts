import type { Database } from "./db.js";
import type { Channels, OutgoingMessage } from "./email.js";
import type { Notification } from "./generated/prisma/client.js";
import { type LogFields, type Logger, errorFields } from "./logger.js";

// The outbox (brief 4, D98). Every email is a Notification row first,
// written in the same transaction as what caused it; this worker sends
// them. It runs inside the API: every 5 seconds, and at once when woken
// after a new row is committed.
//
// A notification is sent once. A transport failure is retried, at once and
// then after 1, 2, 4 and 8 minutes (5 attempts over about 15 minutes); the
// fifth failure marks it FAILED and tells whoever is listening (the admin
// alert, D92). A row is claimed (QUEUED to SENDING) before it's sent, so
// two runs never send it twice. One still SENDING at startup was cut off by
// a stop and is sent again: the relay may then see it twice, the only case
// a duplicate can happen.
//
// The admin alert that emails are failing (D92) is about the relay itself,
// so it would fail too while the relay is down: it keeps trying every 8
// minutes for up to a day, so it goes once the relay answers again.
//
// The message itself, and any links in it, are made when it's sent
// (compose), so no link's token is ever stored.

export const POLL_EVERY_MS = 5_000;
export const MAX_ATTEMPTS = 5;
// The wait after each failed attempt, by how many attempts have been made.
export const RETRY_AFTER_MS = [60_000, 120_000, 240_000, 480_000] as const;
// How long the emails-failing alert keeps trying.
export const RELAY_ALERT_TRIES_FOR_MS = 24 * 60 * 60 * 1000;
// How many due notifications one run takes on.
const BATCH = 20;
// The relay's error, kept on the row for tracing. Never logged: an SMTP
// error can name the address.
const ERROR_MAX_LENGTH = 500;

// Builds the message for a notification, making its links, or null when
// there's nothing left to say (it's then SKIPPED). A throw is a fault, not
// the relay's: the notification fails at once.
export type Compose = (
  notification: Notification,
) => Promise<OutgoingMessage | null>;

export interface OutboxOptions {
  db: Database;
  channels: Channels;
  compose: Compose;
  logger: Logger;
  // Called once for each notification that has failed for good, after it's
  // marked FAILED.
  onFailed?: (notification: Notification) => Promise<void>;
  now?: () => Date;
}

// What's safe to log from a transport error: nodemailer's code, the SMTP
// reply code and the command, never the message.
export function transportErrorFields(error: unknown): LogFields {
  if (!(error instanceof Error)) return { errorName: "non-Error value" };
  const { code, responseCode, command } = error as Error & {
    code?: unknown;
    responseCode?: unknown;
    command?: unknown;
  };
  return {
    errorName: error.name,
    errorCode: typeof code === "string" ? code : null,
    responseCode: typeof responseCode === "number" ? responseCode : null,
    command: typeof command === "string" ? command : null,
  };
}

const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(
    0,
    ERROR_MAX_LENGTH,
  );

export function createOutbox({
  db,
  channels,
  compose,
  logger,
  onFailed = () => Promise.resolve(),
  now = () => new Date(),
}: OutboxOptions) {
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  // Read through a function: TypeScript can't see a wake set it mid-run.
  const repeat = () => again && !stopped;

  const fields = (n: Notification): LogFields => ({
    notificationId: n.id,
    kind: n.kind,
  });

  async function fail(n: Notification, error: string): Promise<void> {
    const failed = await db.notification.update({
      where: { id: n.id },
      data: { status: "FAILED", error },
    });
    try {
      await onFailed(failed);
    } catch (alertError) {
      logger.error(
        "Couldn't raise the alert for a failed notification",
        errorFields(alertError),
      );
    }
  }

  // Claims a due notification and sends it; one another run has already
  // claimed is left to that run.
  async function sendOne(due: Notification): Promise<void> {
    const claimed = await db.notification.updateMany({
      where: { id: due.id, status: "QUEUED" },
      data: { status: "SENDING", attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return;
    const n = await db.notification.findUniqueOrThrow({
      where: { id: due.id },
    });

    let message: OutgoingMessage | null;
    try {
      message = await compose(n);
    } catch (error) {
      logger.error("Couldn't build a notification", {
        ...fields(n),
        ...errorFields(error),
      });
      await fail(n, `Couldn't build the message: ${errorText(error)}`);
      return;
    }
    if (message === null) {
      await db.notification.update({
        where: { id: n.id },
        data: { status: "SKIPPED" },
      });
      logger.info("Notification skipped: nothing left to send", fields(n));
      return;
    }

    try {
      await channels[n.channel].send(message);
    } catch (error) {
      const keepTrying =
        n.alertKind === "EMAILS_FAILING" &&
        now().getTime() - n.createdAt.getTime() < RELAY_ALERT_TRIES_FOR_MS;
      const finalAttempt = n.attempts >= MAX_ATTEMPTS && !keepTrying;
      logger.warn(
        finalAttempt ? "Notification failed" : "Notification not sent yet",
        {
          ...fields(n),
          attempt: n.attempts,
          ...(finalAttempt ? { alert: "notification_failed" } : {}),
          ...transportErrorFields(error),
        },
      );
      if (finalAttempt) {
        await fail(n, errorText(error));
      } else {
        const wait = RETRY_AFTER_MS[n.attempts - 1] ?? RETRY_AFTER_MS[3];
        await db.notification.update({
          where: { id: n.id },
          data: {
            status: "QUEUED",
            error: errorText(error),
            nextAttemptAt: new Date(now().getTime() + wait),
          },
        });
      }
      return;
    }

    await db.notification.update({
      where: { id: n.id },
      data: { status: "SENT", sentAt: now(), error: null },
    });
    logger.info("Notification sent", { ...fields(n), attempt: n.attempts });
  }

  // Sends everything due, in the order it was queued, a batch at a time.
  async function sendDue(): Promise<void> {
    for (;;) {
      const due = await db.notification.findMany({
        where: { status: "QUEUED", nextAttemptAt: { lte: now() } },
        orderBy: { id: "asc" },
        take: BATCH,
      });
      for (const n of due) {
        try {
          await sendOne(n);
        } catch (error) {
          // The database, not the relay: leave it for the next run.
          logger.error("Couldn't process a notification", {
            ...fields(n),
            ...errorFields(error),
          });
        }
      }
      if (due.length < BATCH || stopped) return;
    }
  }

  // One run at a time; a wake during a run starts another straight after.
  function run(): Promise<void> {
    if (running !== null) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await sendDue();
      } while (repeat());
    })()
      .catch((error: unknown) => {
        logger.error("The outbox stopped unexpectedly", errorFields(error));
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    // Sends what's due now; resolves when this run (and any it was asked to
    // repeat) is done. For tests and the timer.
    runOnce: run,
    // After committing new notifications: send them now, not at the next
    // tick.
    wake: () => {
      if (!stopped) void run();
    },
    // At startup: anything a stop cut off mid-send goes back in the queue,
    // then the worker starts.
    start: async () => {
      const resumed = await db.notification.updateMany({
        where: { status: "SENDING" },
        data: { status: "QUEUED" },
      });
      if (resumed.count > 0) {
        logger.warn("Notifications cut off by a stop, sending again", {
          count: resumed.count,
        });
      }
      void run();
      timer = setInterval(() => void run(), POLL_EVERY_MS);
      timer.unref();
    },
    // For shutdown: no more runs, and the one under way finishes.
    stop: async () => {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      await running;
    },
  };
}

export type Outbox = ReturnType<typeof createOutbox>;
