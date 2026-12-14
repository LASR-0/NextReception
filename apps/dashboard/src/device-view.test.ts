import { expect, test } from "vitest";
import {
  batteryText,
  isLowBattery,
  lastSeenText,
  offlineText,
  spacedCode,
  statusOf,
} from "./device-view.js";
import { aDevice, WEST } from "./test/devices.js";

// 10 am on Monday 14 December 2026 in Brisbane.
const NOW = new Date("2026-12-14T00:00:00Z");
const BRISBANE = "Australia/Brisbane";

test("a device's status follows its pairing and check-ins", () => {
  expect(statusOf(aDevice()).label).toBe("Online");
  expect(statusOf(aDevice({ isOnline: false })).label).toBe("Offline");
  expect(statusOf(aDevice({ isOnline: false, lastSeenAt: null })).label).toBe(
    "Not checked in yet",
  );
  expect(statusOf(aDevice({ pairing: "CODE_WAITING" })).label).toBe(
    "Waiting to pair",
  );
  expect(statusOf(aDevice({ pairing: "UNPAIRED" })).label).toBe("Not paired");
});

test("the last check-in reads as how long ago, then when, in the site's zone", () => {
  const seen = (iso: string, zone = BRISBANE) => lastSeenText(iso, zone, NOW);
  expect(seen("2026-12-13T23:59:30Z")).toBe("Just now");
  expect(seen("2026-12-13T23:59:00Z")).toBe("1 minute ago");
  expect(seen("2026-12-13T23:15:00Z")).toBe("45 minutes ago");
  expect(seen("2026-12-13T22:00:00Z")).toBe("8:00 am");
  expect(seen("2026-12-12T23:00:00Z")).toBe("13 Dec 2026, 9:00 am");
  // 6 am in Perth is still today there.
  expect(seen("2026-12-13T22:00:00Z", WEST.timezone)).toBe("6:00 am");
});

test("the battery as a percentage, saying when it's charging or low", () => {
  expect(batteryText(aDevice({ batteryLevel: 0.864 }))).toBe("86%, charging");
  expect(batteryText(aDevice({ batteryLevel: 0.5, isCharging: false }))).toBe(
    "50%",
  );
  expect(batteryText(aDevice({ batteryLevel: null }))).toBeNull();
  expect(isLowBattery(aDevice({ batteryLevel: 0.09, isCharging: false }))).toBe(
    true,
  );
  expect(isLowBattery(aDevice({ batteryLevel: 0.09, isCharging: true }))).toBe(
    false,
  );
});

test("the offline alert says when it stopped and when the one email goes", () => {
  const quiet = aDevice({
    isOnline: false,
    lastSeenAt: "2026-12-13T23:40:00Z",
  });
  expect(offlineText(quiet, 15, NOW)).toBe(
    "Stopped checking in at 9:40 am. If it hasn't checked in by 9:55 am, an admin alert is emailed. Check its charger, the Wi-Fi and that the app is open.",
  );
  expect(
    offlineText(
      { ...quiet, offlineAlertSentAt: "2026-12-13T23:55:30Z" },
      15,
      NOW,
    ),
  ).toBe(
    "Stopped checking in at 9:40 am. An admin alert was emailed at 9:55 am. Check its charger, the Wi-Fi and that the app is open.",
  );
  expect(offlineText(aDevice(), 15, NOW)).toBeNull();
  expect(
    offlineText(aDevice({ isOnline: false, lastSeenAt: null }), 15, NOW),
  ).toBeNull();
});

test("a code is spaced in threes", () => {
  expect(spacedCode("482913")).toBe("482 913");
});
