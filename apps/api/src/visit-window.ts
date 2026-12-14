import { recordAudit } from "./audit.js";
import type { DatabaseClient } from "./db.js";
import { siteTime } from "./notification-emails.js";
import { siteClock } from "./publish.js";
import { nextEndOfDay } from "./sign-in.js";

// When a visitor will leave (brief 4, F1; D90): their visit window, set by
// a host from a link or by anyone who may act on the visit from the
// dashboard. It's a time of day, today in the site's zone, still to come
// and no later than the site's end-of-day sign-out. The visitor is signed
// out when it ends (F2), unless they sign out first.

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface WindowProblem {
  rule: "time_of_day" | "window_in_past" | "window_after_end_of_day";
  message: string;
}

// The moment a time of day today means at a site, or why it can't be the
// window's end.
export function windowEnd(
  until: string,
  now: Date,
  site: { timezone: string; endOfDaySignOut: string },
): { ok: true; at: Date } | ({ ok: false } & WindowProblem) {
  const match = TIME.exec(until);
  if (match === null) {
    return {
      ok: false,
      rule: "time_of_day",
      message: "A time of day is 24-hour HH:MM, like 09:00 or 17:30.",
    };
  }
  const at = new Date(
    Temporal.Instant.fromEpochMilliseconds(now.getTime())
      .toZonedDateTimeISO(site.timezone)
      .startOfDay()
      .with({ hour: Number(match[1]), minute: Number(match[2]) })
      .epochMilliseconds,
  );
  if (at.getTime() <= now.getTime()) {
    return {
      ok: false,
      rule: "window_in_past",
      message: "That time has passed. Pick a time later today.",
    };
  }
  const endOfDay = nextEndOfDay(now, site);
  if (at.getTime() > endOfDay.getTime()) {
    return {
      ok: false,
      rule: "window_after_end_of_day",
      message: `Pick a time no later than ${siteTime(endOfDay, site.timezone)}, when everyone still here is signed out.`,
    };
  }
  return { ok: true, at };
}

// The latest a window can end if set now, by windowEnd's rules: a time
// today in the site's zone, and no later than its next end-of-day
// sign-out. The dashboard offers times up to it.
export function latestLeave(
  now: Date,
  site: { timezone: string; endOfDaySignOut: string },
): Date {
  const lastToday = new Date(
    Temporal.Instant.fromEpochMilliseconds(now.getTime())
      .toZonedDateTimeISO(site.timezone)
      .startOfDay()
      .with({ hour: 23, minute: 59 }).epochMilliseconds,
  );
  const endOfDay = nextEndOfDay(now, site);
  return endOfDay < lastToday ? endOfDay : lastToday;
}

export type WindowResult =
  | { outcome: "set"; siteId: number; expectedOutAt: Date; timezone: string }
  | ({ outcome: "invalid" } & WindowProblem)
  // Signed out already, or a delivery, which is never signed in (D82).
  | { outcome: "notSignedIn"; delivery: boolean }
  | { outcome: "noVisit" };

export interface WindowRequest {
  visitId: number;
  // HH:MM, today in the site's zone.
  until: string;
  // Who did it, for the audit: their email.
  actor: string;
  via: "HOST_LINK" | "DASHBOARD";
  now: Date;
}

// Call inside a transaction.
export async function setVisitWindow(
  tx: DatabaseClient,
  { visitId, until, actor, via, now }: WindowRequest,
): Promise<WindowResult> {
  const visit = await tx.visit.findUnique({
    where: { id: visitId },
    select: { siteId: true, status: true },
  });
  if (visit === null) return { outcome: "noVisit" };
  if (visit.status !== "SIGNED_IN") {
    return { outcome: "notSignedIn", delivery: visit.status === "DELIVERED" };
  }
  const site = await siteClock(tx, visit.siteId);
  const end = windowEnd(until, now, site);
  if (!end.ok) {
    return { outcome: "invalid", rule: end.rule, message: end.message };
  }
  const { count } = await tx.visit.updateMany({
    where: { id: visitId, status: "SIGNED_IN" },
    data: { expectedOutAt: end.at },
  });
  if (count === 0) return { outcome: "notSignedIn", delivery: false };
  await recordAudit(tx, {
    actor,
    action: "visit.window_set",
    entity: "Visit",
    entityId: visitId,
    summary: `Visit ${String(visitId)}'s window set to end at ${until} ${
      via === "HOST_LINK" ? "from a link in an email" : "from the dashboard"
    }`,
    details: {
      siteId: visit.siteId,
      expectedOutAt: end.at.toISOString(),
      via,
    },
  });
  return {
    outcome: "set",
    siteId: visit.siteId,
    expectedOutAt: end.at,
    timezone: site.timezone,
  };
}
