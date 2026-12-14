import { HEARTBEAT_SECONDS, VisitEvent } from "@nextreception/contract";
import { useEffect, useRef, useState } from "react";
import { fetchMe } from "./api.js";

// The live updates (brief 5, C3; D107): GET /api/events, a server-sent
// events stream of which visit changed and how, ids only. A page told of a
// change fetches it again through the usual routes and their access rules.
//
// The stream says `ready` when it opens and sends a heartbeat every 25
// seconds. It's down when it fails, or goes quiet for two heartbeats and
// more: then it's opened again, waiting longer each time it fails. There's
// no replay, so each `ready` after the first means "catch up": what
// changed while it was down was missed. A failed stream may be a sign-in
// that has ended (forward auth redirects it, which an EventSource can't
// follow), so each failure asks /api/me.

export type LiveState =
  // Opening for the first time.
  | "connecting"
  | "live"
  // Failed, and being opened again. The page polls meanwhile.
  | "down"
  | "signed-out";

export interface LiveHandlers {
  // A visit changed.
  onVisit: (event: VisitEvent) => void;
  // The stream is back after being down: fetch everything shown again.
  onCatchUp: () => void;
}

// How long to wait before opening it again, after each failure in a row.
export const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
// Quiet for longer than this, it's taken as down.
export const SILENT_MS = (HEARTBEAT_SECONDS * 2 + 10) * 1_000;
// While it's down, the page fetches its list this often.
export const POLL_MS = 30_000;

export function useLiveVisits(handlers: LiveHandlers): LiveState {
  const [state, setState] = useState<LiveState>("connecting");
  // The latest handlers, so the stream isn't reopened when they change.
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let wasReady = false;
    let stopped = false;

    const listening = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(fail, SILENT_MS);
    };

    const connect = () => {
      source = new EventSource("/api/events");
      listening();
      source.addEventListener("ready", () => {
        listening();
        failures = 0;
        setState("live");
        if (wasReady) latest.current.onCatchUp();
        wasReady = true;
      });
      source.addEventListener("heartbeat", listening);
      source.addEventListener("visit", (message) => {
        listening();
        let data: unknown = null;
        try {
          data = JSON.parse(String(message.data));
        } catch {
          // Not JSON: passed over, as anything else unexpected is.
        }
        const event = VisitEvent.safeParse(data);
        if (event.success) latest.current.onVisit(event.data);
      });
      source.addEventListener("error", fail);
    };

    function fail() {
      if (stopped || source === null) return;
      source.close();
      source = null;
      clearTimeout(watchdog);
      setState("down");
      void fetchMe().then(
        (me) => {
          if (stopped) return;
          if (me.state === "signed-out") {
            stopped = true;
            setState("signed-out");
            return;
          }
          retry = setTimeout(
            connect,
            RETRY_MS[Math.min(failures, RETRY_MS.length - 1)],
          );
          failures += 1;
        },
        () => undefined,
      );
    }

    connect();
    return () => {
      stopped = true;
      source?.close();
      clearTimeout(retry);
      clearTimeout(watchdog);
    };
  }, []);

  return state;
}
