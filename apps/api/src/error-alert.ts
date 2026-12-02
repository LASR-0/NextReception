import type { Logger } from "./logger.js";

// An alert line when server errors repeat (decision D34): one 500 is logged
// and left at that, but several close together mean something is broken.
// When THRESHOLD of them fall within WINDOW_MS, one line is logged with
// `alert: "repeated_errors"`, then no more for QUIET_MS, so a lasting fault
// gives an alert an hour rather than one per failing request. Each 500 is
// still logged on its own, with its cause (errors.ts).
//
// Counted in memory: a restart starts the count again.

export const THRESHOLD = 5;
export const WINDOW_MS = 10 * 60 * 1000;
export const QUIET_MS = 60 * 60 * 1000;

export function createErrorAlert({
  logger,
  now = () => Date.now(),
}: {
  logger: Logger;
  now?: () => number;
}) {
  let recent: number[] = [];
  let lastAlertAt: number | null = null;

  return {
    // Called once for each 500.
    record: () => {
      const at = now();
      recent = recent.filter((time) => at - time < WINDOW_MS);
      recent.push(at);
      if (recent.length < THRESHOLD) return;
      if (lastAlertAt !== null && at - lastAlertAt < QUIET_MS) return;
      lastAlertAt = at;
      logger.error("Repeated server errors", {
        alert: "repeated_errors",
        count: recent.length,
        windowMinutes: WINDOW_MS / 60_000,
      });
    },
  };
}
