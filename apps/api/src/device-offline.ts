import type { Database } from "./db.js";
import type { Logger } from "./logger.js";
import { readAlertRecipients, readNumberSetting } from "./settings.js";

// The offline-device email (brief 4, H1; D95): a paired kiosk iPad that
// hasn't checked in for DEVICE_OFFLINE_ALERT_MINUTES is emailed about to
// the alert recipients (ALERT_EMAILS, else the admins), once per outage,
// at any hour, outside D92's daily limit. offlineAlertSentAt marks the
// outage; its next check-in clears it. An iPad that has never checked in
// since it was paired isn't counted: it hasn't started yet.

export async function queueOfflineAlerts(
  db: Database,
  adminEmails: ReadonlySet<string>,
  now: Date,
): Promise<number[]> {
  const minutes = await readNumberSetting(db, "DEVICE_OFFLINE_ALERT_MINUTES");
  const quietSince = new Date(now.getTime() - minutes * 60_000);
  const quiet = await db.device.findMany({
    where: {
      tokenHash: { not: null },
      offlineAlertSentAt: null,
      lastSeenAt: { not: null, lt: quietSince },
    },
    orderBy: { id: "asc" },
    select: { id: true, siteId: true },
  });
  const alerted: number[] = [];
  for (const device of quiet) {
    const queued = await db.$transaction(async (tx) => {
      const { count } = await tx.device.updateMany({
        where: {
          id: device.id,
          tokenHash: { not: null },
          offlineAlertSentAt: null,
          lastSeenAt: { lt: quietSince },
        },
        data: { offlineAlertSentAt: now },
      });
      if (count === 0) return false;
      const recipients = await readAlertRecipients(tx, adminEmails);
      await tx.notification.createMany({
        data: recipients.map((toEmail) => ({
          kind: "DEVICE_OFFLINE" as const,
          deviceId: device.id,
          siteId: device.siteId,
          toEmail,
          createdAt: now,
          nextAttemptAt: now,
        })),
      });
      return true;
    });
    if (queued) alerted.push(device.id);
  }
  return alerted;
}

export function deviceOfflineTask(
  db: Database,
  adminEmails: ReadonlySet<string>,
  logger: Logger,
  onQueued: () => void,
) {
  return {
    name: "device_offline",
    run: async (now: Date) => {
      const alerted = await queueOfflineAlerts(db, adminEmails, now);
      for (const deviceId of alerted) {
        logger.warn("A kiosk iPad has stopped checking in", {
          alert: "device_offline",
          deviceId,
        });
      }
      if (alerted.length > 0) onQueued();
    },
  };
}
