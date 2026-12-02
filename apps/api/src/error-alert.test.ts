import { expect, test } from "vitest";
import {
  QUIET_MS,
  THRESHOLD,
  WINDOW_MS,
  createErrorAlert,
} from "./error-alert.js";
import { createLogger } from "./logger.js";

// The repeated-errors alert (D34): one line when 500s pile up, then quiet
// for a while.

const MINUTE = 60_000;

function setUp() {
  const lines: Record<string, unknown>[] = [];
  let now = 0;
  const alert = createErrorAlert({
    logger: createLogger({
      level: "debug",
      write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    }),
    now: () => now,
  });
  return {
    lines,
    // A 500, `minutes` after the last one.
    errorAfter: (minutes: number) => {
      now += minutes * MINUTE;
      alert.record();
    },
  };
}

test(`${String(THRESHOLD)} errors within the window give one alert line`, () => {
  const { lines, errorAfter } = setUp();
  for (let n = 1; n < THRESHOLD; n++) errorAfter(1);
  expect(lines).toEqual([]);

  errorAfter(1);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    level: "error",
    msg: "Repeated server errors",
    alert: "repeated_errors",
    count: THRESHOLD,
    windowMinutes: WINDOW_MS / MINUTE,
  });
});

test("errors spread wider than the window never alert", () => {
  const { lines, errorAfter } = setUp();
  for (let n = 0; n < 20; n++) errorAfter(WINDOW_MS / MINUTE / (THRESHOLD - 1));
  expect(lines).toEqual([]);
});

test("stays quiet after an alert, then alerts again if errors carry on", () => {
  const { lines, errorAfter } = setUp();
  for (let n = 0; n < THRESHOLD; n++) errorAfter(0);
  // Still failing, every minute, for just under the quiet period.
  for (let n = 1; n < QUIET_MS / MINUTE; n++) errorAfter(1);
  expect(lines).toHaveLength(1);

  errorAfter(1);
  expect(lines).toHaveLength(2);
});
