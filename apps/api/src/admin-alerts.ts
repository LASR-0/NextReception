import type { Database } from "./db.js";
import type { AdminAlertKind } from "./generated/prisma/enums.js";
import { type Logger, errorFields } from "./logger.js";
import { readAlertRecipients } from "./settings.js";

// Admin alerts by email (brief 4, H2; D92): a failed HRT sync, a failed
// backup, emails failing to send and a visit that reached nobody. Each
// goes to the alert recipients (ALERT_EMAILS, else the admins) as one
// ADMIN_ALERT notification per address.
//
// Only what matters, and not too often: each kind at most once in 24
// hours, and at most 3 alerts in 24 hours in all, first come first sent.
// The limits count alerts, not emails (an alert to three admins is one),
// and are counted from the Notification table, so they survive a restart.
// As each kind comes at most once, the kinds sent in the last 24 hours are
// also the alerts sent. Past either limit the alert is a log line only,
// as the line each one already writes with its `alert` marker.
//
// A quiet kiosk iPad is emailed outside these limits (D95,
// device-offline.ts).

export const ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ALERTS_PER_WINDOW = 3;

// What an alert says, kept on its rows as JSON for the email: never a
// name, an address or anything a visitor typed.
export type AdminAlert =
  | {
      kind: "HRT_SYNC_FAILED";
      // HRT's failure reason, and the sync's message for people.
      reason: string;
      message: string;
    }
  | { kind: "BACKUP_FAILED" }
  // The kind of the notification whose failure raised it.
  | { kind: "EMAILS_FAILING"; failedKind: string }
  | { kind: "VISIT_REACHED_NOBODY"; visitId: number };

export type AlertOutcome =
  "queued" | "already_sent" | "limit_reached" | "no_recipients";

const MESSAGE_MAX_LENGTH = 500;

function detailsOf(alert: AdminAlert): string | null {
  switch (alert.kind) {
    case "HRT_SYNC_FAILED":
      return JSON.stringify({
        reason: alert.reason,
        message: alert.message.slice(0, MESSAGE_MAX_LENGTH),
      });
    case "EMAILS_FAILING":
      return JSON.stringify({ failedKind: alert.failedKind });
    default:
      return null;
  }
}

export async function queueAdminAlert(
  db: Database,
  adminEmails: ReadonlySet<string>,
  alert: AdminAlert,
  now: Date,
): Promise<AlertOutcome> {
  return db.$transaction(async (tx) => {
    const since = new Date(now.getTime() - ALERT_WINDOW_MS);
    const sent = await tx.notification.findMany({
      where: { kind: "ADMIN_ALERT", createdAt: { gt: since } },
      distinct: ["alertKind"],
      select: { alertKind: true },
    });
    const kinds = new Set<AdminAlertKind | null>(
      sent.map((row) => row.alertKind),
    );
    if (kinds.has(alert.kind)) return "already_sent";
    if (kinds.size >= ALERTS_PER_WINDOW) return "limit_reached";

    const recipients = await readAlertRecipients(tx, adminEmails);
    if (recipients.length === 0) return "no_recipients";
    const visit =
      alert.kind === "VISIT_REACHED_NOBODY" ? { visitId: alert.visitId } : {};
    await tx.notification.createMany({
      data: recipients.map((toEmail) => ({
        kind: "ADMIN_ALERT" as const,
        alertKind: alert.kind,
        details: detailsOf(alert),
        ...visit,
        toEmail,
        createdAt: now,
        nextAttemptAt: now,
      })),
    });
    return "queued";
  });
}

export interface AdminAlertsOptions {
  db: Database;
  adminEmails: ReadonlySet<string>;
  logger: Logger;
  // After an alert's rows are committed: send them now.
  onQueued: () => void;
  now?: () => Date;
}

// For the API's runners: raise never throws, as what failed has already
// been logged by its own line.
export function createAdminAlerts({
  db,
  adminEmails,
  logger,
  onQueued,
  now = () => new Date(),
}: AdminAlertsOptions) {
  return {
    raise: async (alert: AdminAlert): Promise<AlertOutcome | null> => {
      try {
        const outcome = await queueAdminAlert(db, adminEmails, alert, now());
        if (outcome === "queued") {
          logger.info("Admin alert queued", { alertKind: alert.kind });
          onQueued();
        } else {
          logger.info("Admin alert not emailed", {
            alertKind: alert.kind,
            why: outcome,
          });
        }
        return outcome;
      } catch (error) {
        logger.error("Couldn't queue an admin alert", {
          alertKind: alert.kind,
          ...errorFields(error),
        });
        return null;
      }
    },
  };
}

export type AdminAlerts = ReturnType<typeof createAdminAlerts>;
