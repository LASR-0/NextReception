import { HEARTBEAT_SECONDS, VisitEvent } from "@nextreception/contract";
import { type Response, Router } from "express";
import type { Database } from "./db.js";
import { HttpError } from "./errors.js";
import { type StaffMember, staffOf } from "./identity.js";
import { errorFields, type Logger } from "./logger.js";
import { accessFields, visitAccess } from "./visit-access.js";
import type { VisitEvents } from "./visit-events.js";

// GET /api/events, the live updates (brief 5, B2; D107): a server-sent
// events stream for each signed-in person's open page, carrying the visit
// events (B1) for visits they may see, and a heartbeat. The contract
// (schemas/events.ts) describes its messages.
//
// Who may hear of a visit is decided when it changes, by the same rules as
// the visit routes (D69, D96), worked out afresh each time: what they may
// see can change while a page stays open (a claim, a setup published, an
// HRT sync). A stream's events are checked and sent one at a time, in the
// order they happened.
//
// Caddy passes the stream straight on (it flushes text/event-stream as it
// comes); Node's own timeouts don't apply to a response this long, and
// the heartbeat keeps anything in between from counting it idle (lead 1,
// deploy/caddy/test/check.sh).

// More streams than this for one person (pages left open in many tabs, or
// something reconnecting in a loop) are refused.
export const MAX_STREAMS_PER_PERSON = 10;
export const TOO_MANY_STREAMS =
  "You have too many pages open with live updates. Close some, then reload this one.";

export interface EventStreamOptions {
  db: Database;
  visitEvents: VisitEvents;
  logger: Logger;
  // How often to send a heartbeat; the contract's 25 seconds by default.
  heartbeatMs?: number;
}

export interface EventStreams {
  router: Router;
  // The streams open now.
  readonly count: number;
  // Ends every stream, for shutdown: the server's close waits for open
  // responses, and a stream would never finish by itself. Pages reconnect
  // once the API is back.
  closeAll(): void;
}

// One server-sent event. Its data is JSON on one line, so never holds a
// line break.
const message = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

// Whether this person may see the visit now.
async function mayHear(
  db: Database,
  staff: StaffMember,
  event: VisitEvent,
): Promise<boolean> {
  const visit = await db.visit.findUnique({
    where: { id: event.visitId },
    select: accessFields,
  });
  if (visit === null) return false;
  const access = await visitAccess(db, staff);
  return access.permissionsFor(visit).canSee;
}

export function createEventStreams({
  db,
  visitEvents,
  logger,
  heartbeatMs = HEARTBEAT_SECONDS * 1000,
}: EventStreamOptions): EventStreams {
  const open = new Set<Response>();
  const perPerson = new Map<string, number>();
  const router = Router();

  router.get("/events", (_req, res) => {
    const staff = staffOf(res);
    const theirs = perPerson.get(staff.email) ?? 0;
    if (theirs >= MAX_STREAMS_PER_PERSON) {
      throw new HttpError("too_many_requests", TOO_MANY_STREAMS);
    }
    perPerson.set(staff.email, theirs + 1);
    open.add(res);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    // Cache-Control is already no-store, as on every response. This is
    // for any proxy that buffers unless told not to.
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(message("ready", {}));

    let closed = false;
    // Each event waits for the one before, so they're sent in order.
    let sending = Promise.resolve();
    const unsubscribe = visitEvents.subscribe((event) => {
      sending = sending
        .then(async () => {
          if (closed) return;
          if (await mayHear(db, staff, event)) {
            res.write(message("visit", VisitEvent.parse(event)));
          }
        })
        .catch((error: unknown) => {
          logger.error("Couldn't send a visit event", {
            ...errorFields(error),
            visitId: event.visitId,
          });
        });
    });
    const heartbeat = setInterval(() => {
      res.write(message("heartbeat", {}));
    }, heartbeatMs);

    res.on("close", () => {
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
      open.delete(res);
      const left = (perPerson.get(staff.email) ?? 1) - 1;
      if (left === 0) perPerson.delete(staff.email);
      else perPerson.set(staff.email, left);
    });
  });

  return {
    router,
    get count() {
      return open.size;
    },
    closeAll() {
      for (const res of open) res.end();
    },
  };
}
