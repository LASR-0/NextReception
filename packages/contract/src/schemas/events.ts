import { z } from "zod";

// GET /api/events: the live updates (brief 5, B2; D107). A server-sent
// events stream for the signed-in person. Each message names a visit that
// changed and what happened, for visits they may see; the page then fetches
// what changed through the visit routes. Nothing a visitor typed is in it.
//
//   event: ready       once, when the stream opens (data: {})
//   event: visit       a change to a visit (data: a VisitEvent)
//   event: heartbeat   every 25 seconds (data: {}), so a page can tell a
//                      quiet stream from one that has stopped
//
// There's no replay: after reconnecting, a page fetches its list again.

export const VisitChange = z
  .enum(["SIGNED_IN", "CLAIMED", "WINDOW_SET", "SIGNED_OUT"])
  .describe(
    "What happened: signed in (a delivery too, when recorded), claimed, its window set, or signed out",
  )
  .meta({ id: "VisitChange" });
export type VisitChange = z.infer<typeof VisitChange>;

export const VisitEvent = z
  .object({
    visitId: z.number().int(),
    siteId: z.number().int(),
    change: VisitChange,
  })
  .meta({ id: "VisitEvent" });
export type VisitEvent = z.infer<typeof VisitEvent>;

// How often the stream sends a heartbeat.
export const HEARTBEAT_SECONDS = 25;
