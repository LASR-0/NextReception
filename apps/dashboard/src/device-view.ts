import type { Device } from "@nextreception/contract";
import { dayIn, formatMoment, formatTime } from "./times.js";

// What the Devices page says about a device (brief 5, E1): its status, when
// it last checked in, its battery, and the offline alert in words (D95).
// Times are in the device's site's zone, like every time on the dashboard.

export interface DeviceStatus {
  label: string;
  variant: "success" | "danger" | "attention" | "secondary";
}

// Online after a check-in within the online setting's minutes (D77); a
// paired iPad that hasn't checked in since isn't counted as offline yet, as
// the offline alert doesn't count it either.
export function statusOf(device: Device): DeviceStatus {
  switch (device.pairing) {
    case "PAIRED":
      if (device.isOnline) return { label: "Online", variant: "success" };
      if (device.lastSeenAt === null) {
        return { label: "Not checked in yet", variant: "attention" };
      }
      return { label: "Offline", variant: "danger" };
    case "CODE_WAITING":
      return { label: "Waiting to pair", variant: "attention" };
    case "UNPAIRED":
      return { label: "Not paired", variant: "secondary" };
  }
}

// Offline: paired, and has checked in before, but not lately.
export const isOffline = (device: Device): boolean =>
  device.pairing === "PAIRED" && !device.isOnline && device.lastSeenAt !== null;

// A moment as the page shows it: the time alone on the site's today, else
// the date too, e.g. "7:58 am" or "13 Dec 2026, 7:58 am".
export function when(at: string, timeZone: string, now: Date): string {
  return dayIn(timeZone, at) === dayIn(timeZone, now)
    ? formatTime(at, timeZone)
    : formatMoment(at, timeZone);
}

// Its last check-in: "Just now" within the minute, "5 minutes ago" within
// the hour, else when.
export function lastSeenText(
  lastSeenAt: string,
  timeZone: string,
  now: Date,
): string {
  const minutes = Math.floor(
    (now.getTime() - new Date(lastSeenAt).getTime()) / 60_000,
  );
  if (minutes < 1) return "Just now";
  if (minutes < 60) {
    return minutes === 1 ? "1 minute ago" : `${String(minutes)} minutes ago`;
  }
  return when(lastSeenAt, timeZone, now);
}

// Its battery at its last check-in, e.g. "86%, charging"; null when iOS
// didn't know.
export function batteryText(device: Device): string | null {
  if (device.batteryLevel === null) return null;
  const percent = `${String(Math.round(device.batteryLevel * 100))}%`;
  return device.isCharging === true ? `${percent}, charging` : percent;
}

// Low enough to need the charger soon.
export const LOW_BATTERY = 0.15;

export const isLowBattery = (device: Device): boolean =>
  device.batteryLevel !== null &&
  device.batteryLevel < LOW_BATTERY &&
  device.isCharging !== true;

// The offline alert in words (D95): when it stopped, and when the one email
// for this outage went, or will go if it stays quiet. Null unless offline.
export function offlineText(
  device: Device,
  offlineAlertMinutes: number,
  now: Date,
): string | null {
  if (!isOffline(device) || device.lastSeenAt === null) return null;
  const { timezone } = device.site;
  const stopped = `Stopped checking in at ${when(device.lastSeenAt, timezone, now)}.`;
  const alert =
    device.offlineAlertSentAt === null
      ? `If it hasn't checked in by ${when(
          new Date(
            new Date(device.lastSeenAt).getTime() +
              offlineAlertMinutes * 60_000,
          ).toISOString(),
          timezone,
          now,
        )}, an admin alert is emailed.`
      : `An admin alert was emailed at ${when(device.offlineAlertSentAt, timezone, now)}.`;
  return `${stopped} ${alert} Check its charger, the Wi-Fi and that the app is open.`;
}

// A pairing code as it's easiest to read and type: "482 913".
export const spacedCode = (code: string): string =>
  `${code.slice(0, 3)} ${code.slice(3)}`;
