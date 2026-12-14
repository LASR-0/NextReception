import { recordAudit } from "./audit.js";
import type { Database } from "./db.js";
import type { Logger } from "./logger.js";
import { type SiteClock, siteClock } from "./publish.js";
import { nextEndOfDay } from "./sign-in.js";
import { type VisitEvents, noVisitEvents } from "./visit-events.js";

// Signing out visitors whose visit has ended (brief 4, F2; D90), each
// minute. A visit's window is its expectedOutAt (D79), never later than
// the site's end-of-day sign-out on the day it began: at the window's end
// it's signed out as VISIT_WINDOW, or as END_OF_DAY when the end of day
// comes first or is the window. A visit with no window (signed in before
// windows) goes at the end of day. Each is recorded at the moment it was
// due, by the system, with an audit event, so a restart that missed it
// still records when the visit ended.

export interface AutoSignOutCounts {
  windowEnded: number;
  endOfDay: number;
}

export async function signOutDueVisits(
  db: Database,
  now: Date,
  visitEvents: VisitEvents = noVisitEvents(),
): Promise<AutoSignOutCounts> {
  const visits = await db.visit.findMany({
    where: { status: "SIGNED_IN", signedInAt: { lte: now } },
    orderBy: { id: "asc" },
    select: { id: true, siteId: true, signedInAt: true, expectedOutAt: true },
  });
  const clocks = new Map<number, SiteClock>();
  const counts: AutoSignOutCounts = { windowEnded: 0, endOfDay: 0 };

  for (const visit of visits) {
    let clock = clocks.get(visit.siteId);
    if (clock === undefined) {
      clock = await siteClock(db, visit.siteId);
      clocks.set(visit.siteId, clock);
    }
    const endOfDay = nextEndOfDay(visit.signedInAt, clock);
    const window = visit.expectedOutAt;
    const byWindow = window !== null && window.getTime() < endOfDay.getTime();
    const due = byWindow ? window : endOfDay;
    if (due.getTime() > now.getTime()) continue;

    const method = byWindow ? "VISIT_WINDOW" : "END_OF_DAY";
    const signedOut = await db.$transaction(async (tx) => {
      const { count } = await tx.visit.updateMany({
        where: { id: visit.id, status: "SIGNED_IN" },
        data: {
          status: "SIGNED_OUT",
          signedOutAt: due,
          signOutMethod: method,
          signedOutBy: null,
        },
      });
      if (count === 0) return false;
      await recordAudit(tx, {
        actor: "system",
        action: "visit.signed_out",
        entity: "Visit",
        entityId: visit.id,
        summary: `Visit ${String(visit.id)} signed out ${
          byWindow ? "at the end of its window" : "at the site's end of day"
        }`,
        details: { siteId: visit.siteId, method },
      });
      return true;
    });
    if (signedOut) {
      visitEvents.publish({
        visitId: visit.id,
        siteId: visit.siteId,
        change: "SIGNED_OUT",
      });
      if (byWindow) counts.windowEnded += 1;
      else counts.endOfDay += 1;
    }
  }
  return counts;
}

export function autoSignOutTask(
  db: Database,
  logger: Logger,
  visitEvents: VisitEvents = noVisitEvents(),
) {
  return {
    name: "auto_sign_out",
    run: async (now: Date) => {
      const counts = await signOutDueVisits(db, now, visitEvents);
      if (counts.windowEnded + counts.endOfDay > 0) {
        logger.info("Visitors signed out automatically", { ...counts });
      }
    },
  };
}
