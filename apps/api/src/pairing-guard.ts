import type { Logger } from "./logger.js";

// The limit on guessing pairing codes (D71). A code is six digits, so
// without a limit it could be found by trying them all. Ten wrong codes
// within 10 minutes, from any iPad, stop all pairing, a right code
// included, until they're 10 minutes old. Pairing is rare, so a real
// admin rarely meets it; when they do, the alert line says why.
//
// Each attempt counts as wrong from the moment it starts, and is forgiven
// only once its code proves right. Counting at the end instead would let
// many guesses sent at once all pass the check before any was counted.
//
// Counted in memory, like the rate limits: a restart starts again.

export const PAIRING_GUESSES = 10;
export const PAIRING_GUESS_WINDOW_MS = 10 * 60 * 1000;

export interface PairingAttempt {
  // The code was right: it no longer counts.
  right: () => void;
  // The code was wrong: it keeps counting, and may stop pairing.
  wrong: () => void;
}

export interface PairingGuard {
  // Milliseconds until pairing is open again; 0 while it is.
  closedForMs: () => number;
  // Counts an attempt, before its code is checked. Call only while open.
  attempt: () => PairingAttempt;
}

export function createPairingGuard({
  logger,
  now = () => Date.now(),
}: {
  logger: Logger;
  now?: () => number;
}): PairingGuard {
  // When each attempt still counting began, oldest first.
  let attempts: { at: number }[] = [];
  let lastAlertAt: number | null = null;

  const current = (at: number) => {
    attempts = attempts.filter(
      (attempt) => at - attempt.at < PAIRING_GUESS_WINDOW_MS,
    );
    return attempts;
  };

  return {
    closedForMs: () => {
      const at = now();
      const counting = current(at);
      if (counting.length < PAIRING_GUESSES) return 0;
      // Open again when enough of them are old: the one that brings the
      // count below the limit is this far from the end of the list.
      const reopening = counting[counting.length - PAIRING_GUESSES];
      return reopening === undefined
        ? 0
        : reopening.at + PAIRING_GUESS_WINDOW_MS - at;
    },

    attempt: () => {
      const attempt = { at: now() };
      current(attempt.at).push(attempt);
      return {
        right: () => {
          attempts = attempts.filter((counted) => counted !== attempt);
        },
        wrong: () => {
          const at = now();
          // One alert a window, when the wrong codes reach the limit: a
          // lasting attack doesn't log a line a minute.
          if (
            current(at).length >= PAIRING_GUESSES &&
            (lastAlertAt === null ||
              at - lastAlertAt >= PAIRING_GUESS_WINDOW_MS)
          ) {
            lastAlertAt = at;
            logger.error("Pairing stopped after repeated wrong codes", {
              alert: "pairing_locked",
              count: PAIRING_GUESSES,
              windowMinutes: PAIRING_GUESS_WINDOW_MS / 60_000,
            });
          }
        },
      };
    },
  };
}
