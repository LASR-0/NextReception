import type { Database } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";

// The audit log (the AuditEvent table). Every change made through the API
// or by the sync records one event, inside the same transaction as the
// change, so the log can't claim a change that was rolled back or miss one
// that wasn't. A failure is recorded after its transaction has rolled back,
// with the database itself.
//
// Like the logs, an event holds only plain values. It never holds a mobile
// number, the HRT key, or anything a visitor typed.

// Every kind of change, so a typo can't start a new one. Each work package
// adds its own.
export const AUDIT_ACTIONS = [
  // The HRT sync (work package E): one event per run, either way.
  "hrt.sync.succeeded",
  "hrt.sync.failed",
  // Kiosk configuration (brief 2): one event per change, by an admin.
  "site.created",
  "site.updated",
  "site.deleted",
  "button.created",
  "button.saved",
  "button.deactivated",
  "button.reactivated",
  "button.deleted",
  "button.copied",
  "buttons.reordered",
  "department.hidden",
  "department.shown",
  "site.imported",
  "site.published",
  "site.discarded",
  // Kiosk iPads (brief 3, C): one event per change, by an admin. Never the
  // pairing code or the token.
  "device.added",
  "device.renamed",
  "device.code_issued",
  "device.unpaired",
  "device.deleted",
  // By the device itself, as device:<id>.
  "device.paired",
  // Settings (brief 3, F1): one event per setting changed, by an admin.
  "setting.updated",
  // Visits (brief 3, F4): a sign-out from the dashboard, by a staff member.
  // Never the visitor's name or anything they typed.
  "visit.signed_out",
  // Brief 4, D3: a claim, by link or from the dashboard, by the person.
  "visit.claimed",
  // Brief 4, F1: when a visitor will leave, by link or from the dashboard.
  "visit.window_set",
  // Brief 4, G1: away periods, set or ended, by the person or an admin.
  "person.away_set",
  "person.away_ended",
  // Brief 4, G2: backups, set or removed, by the person or an admin.
  "person.backup_set",
  "person.backup_removed",
  // Brief 4, G3: an email override, set or cleared, by an admin.
  "person.email_override_set",
  "person.email_override_cleared",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

// The sync and other jobs act as "system"; a staff member by their email;
// a kiosk iPad as device:<id> (devices.ts).
export const SYSTEM_ACTOR = "system";

export interface AuditEventInput {
  actor: string;
  action: AuditAction;
  // The table and row, when the change is about one.
  entity?: string;
  entityId?: string | number;
  summary: string;
  details?: Readonly<Record<string, string | number | boolean | null>>;
}

const SUMMARY_MAX = 500;

// Records an event. Pass the transaction the change runs in, or the
// database itself for an event that must survive one rolling back.
export async function recordAudit(
  client: Database | Prisma.TransactionClient,
  event: AuditEventInput,
): Promise<void> {
  const actor = event.actor.trim();
  const summary = event.summary.trim();
  if (actor === "") throw new Error("An audit event needs an actor");
  if (summary === "" || summary.length > SUMMARY_MAX) {
    throw new Error(
      `An audit event needs a summary of 1 to ${String(SUMMARY_MAX)} characters`,
    );
  }
  await client.auditEvent.create({
    data: {
      actor,
      action: event.action,
      entity: event.entity ?? null,
      entityId: event.entityId === undefined ? null : String(event.entityId),
      summary,
      details: event.details ?? undefined,
    },
  });
}
