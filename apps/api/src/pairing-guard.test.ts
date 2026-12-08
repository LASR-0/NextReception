import { describe, expect, test } from "vitest";
import { createLogger } from "./logger.js";
import {
  PAIRING_GUESS_WINDOW_MS,
  PAIRING_GUESSES,
  createPairingGuard,
} from "./pairing-guard.js";

// D71's limit on guessing pairing codes, on a clock the test moves.

function setUp() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: "info",
    write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  let now = 1_000_000;
  const guard = createPairingGuard({ logger, now: () => now });
  const alerts = () => lines.filter((line) => line.alert === "pairing_locked");
  return {
    guard,
    alerts,
    advance: (ms: number) => {
      now += ms;
    },
    wrongGuesses: (count: number) => {
      for (let i = 0; i < count; i += 1) guard.attempt().wrong();
    },
  };
}

describe("the pairing guard", () => {
  test("stays open below ten wrong codes", () => {
    const { guard, wrongGuesses, alerts } = setUp();
    wrongGuesses(PAIRING_GUESSES - 1);
    expect(guard.closedForMs()).toBe(0);
    expect(alerts()).toEqual([]);
  });

  test("closes at ten wrong codes, until the first of them is 10 minutes old", () => {
    const { guard, wrongGuesses, advance } = setUp();
    wrongGuesses(1);
    advance(60_000);
    wrongGuesses(PAIRING_GUESSES - 1);
    expect(guard.closedForMs()).toBe(PAIRING_GUESS_WINDOW_MS - 60_000);
    advance(PAIRING_GUESS_WINDOW_MS - 60_000 - 1);
    expect(guard.closedForMs()).toBe(1);
    advance(1);
    expect(guard.closedForMs()).toBe(0);
    // Nine are still recent, so one more wrong code closes it again.
    wrongGuesses(1);
    expect(guard.closedForMs()).toBe(60_000);
  });

  test("forgets a right code", () => {
    const { guard, wrongGuesses } = setUp();
    wrongGuesses(PAIRING_GUESSES - 1);
    guard.attempt().right();
    expect(guard.closedForMs()).toBe(0);
  });

  test("counts attempts still being checked, so a burst can't slip past", () => {
    const { guard } = setUp();
    const pending = Array.from({ length: PAIRING_GUESSES }, () =>
      guard.attempt(),
    );
    expect(guard.closedForMs()).toBeGreaterThan(0);
    pending[0]?.right();
    expect(guard.closedForMs()).toBe(0);
  });

  test("logs one alert line when it closes, and no more within the window", () => {
    const { wrongGuesses, alerts, advance } = setUp();
    wrongGuesses(PAIRING_GUESSES);
    expect(alerts()).toEqual([
      expect.objectContaining({
        level: "error",
        msg: "Pairing stopped after repeated wrong codes",
        alert: "pairing_locked",
        count: PAIRING_GUESSES,
        windowMinutes: 10,
      }),
    ]);
    wrongGuesses(5);
    advance(PAIRING_GUESS_WINDOW_MS - 1);
    wrongGuesses(PAIRING_GUESSES);
    expect(alerts()).toHaveLength(1);
    advance(1);
    wrongGuesses(1);
    expect(alerts()).toHaveLength(2);
  });

  test("doesn't alert when the tenth attempt was right", () => {
    const { guard, wrongGuesses, alerts } = setUp();
    wrongGuesses(PAIRING_GUESSES - 1);
    guard.attempt().right();
    expect(alerts()).toEqual([]);
  });
});
