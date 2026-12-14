import type { Device } from "@nextreception/contract";

// Kiosk iPads for the dashboard's tests. Every site and device is invented.

export const NORTH = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
export const WEST = {
  id: 2,
  displayName: "Example West",
  timezone: "Australia/Perth",
};

let nextId = 0;
// A paired iPad at Example North, online, as it reported at 9:59 am on
// Monday 14 December 2026 in Brisbane.
export function aDevice(fields: Partial<Device> = {}): Device {
  nextId += 1;
  return {
    id: nextId,
    name: "Front desk",
    site: NORTH,
    pairing: "PAIRED",
    pairingExpiresAt: null,
    pairedAt: "2026-11-26T01:00:00Z",
    revokedAt: null,
    isOnline: true,
    lastSeenAt: "2026-12-13T23:59:30Z",
    batteryLevel: 0.86,
    isCharging: true,
    appVersion: "1.0 (14)",
    offlineAlertSentAt: null,
    createdAt: "2026-11-26T00:55:00Z",
    ...fields,
  };
}
