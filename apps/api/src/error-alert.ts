import type { Logger } from "./logger.js";

// An alert line when something repeats. One server error, or one bad link,
// is logged and left at that, but several close together mean something is
// wrong. When `threshold` of them fall within `windowMs`, one line is logged
// with its `alert` name, then no more for `quietMs`, so a lasting fault gives
// an alert an hour rather than one per request. Each is still logged on its
// own.
//
// Counted in memory: a restart starts the count again.

export interface BurstAlert {
  // Called once for each occurrence.
  record: () => void;
}

export function createBurstAlert({
  logger,
  level,
  alert,
  message,
  threshold,
  windowMs,
  quietMs,
  now = () => Date.now(),
}: {
  logger: Logger;
  level: "warn" | "error";
  alert: string;
  message: string;
  threshold: number;
  windowMs: number;
  quietMs: number;
  now?: () => number;
}): BurstAlert {
  let recent: number[] = [];
  let lastAlertAt: number | null = null;

  return {
    record: () => {
      const at = now();
      recent = recent.filter((time) => at - time < windowMs);
      recent.push(at);
      if (recent.length < threshold) return;
      if (lastAlertAt !== null && at - lastAlertAt < quietMs) return;
      lastAlertAt = at;
      logger[level](message, {
        alert,
        count: recent.length,
        windowMinutes: windowMs / 60_000,
      });
    },
  };
}

// Repeated server errors (decision D34): each 500 is logged with its cause
// (errors.ts); 5 within 10 minutes is `alert: "repeated_errors"`.
export const THRESHOLD = 5;
export const WINDOW_MS = 10 * 60 * 1000;
export const QUIET_MS = 60 * 60 * 1000;

export function createErrorAlert({
  logger,
  now = () => Date.now(),
}: {
  logger: Logger;
  now?: () => number;
}): BurstAlert {
  return createBurstAlert({
    logger,
    level: "error",
    alert: "repeated_errors",
    message: "Repeated server errors",
    threshold: THRESHOLD,
    windowMs: WINDOW_MS,
    quietMs: QUIET_MS,
    now,
  });
}
