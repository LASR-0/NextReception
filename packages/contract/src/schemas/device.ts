import { z } from "zod";
import { plainText } from "./shared.js";

// Kiosk iPads, for admins (brief 3, C2). An admin adds a device to a site
// and gets a six-digit code; the iPad exchanges it for a token (C3). A
// device's life (D70): unpairing revokes its token and keeps the device;
// "Pair again" gives it a new code; it can be deleted only while no visit
// came from it.

// The longest name a device can have, in characters, after trimming.
export const DEVICE_NAME_MAX = 60;

// A device's name: one line, shown in the dashboard and on visits.
const DeviceName = plainText({ max: DEVICE_NAME_MAX })
  .min(1)
  .describe('What admins call it, e.g. "Front desk"');

// Where a device stands with pairing. PAIRED: it has a token. CODE_WAITING:
// a pairing code is waiting to be used and hasn't expired. UNPAIRED:
// neither, because it was unpaired or its code expired unused.
export const DevicePairing = z
  .enum(["PAIRED", "CODE_WAITING", "UNPAIRED"])
  .meta({ id: "DevicePairing" });
export type DevicePairing = z.infer<typeof DevicePairing>;

// The site a device belongs to, with its zone so times can be shown in it.
export const DeviceSite = z
  .object({
    id: z.number().int(),
    displayName: z.string(),
    timezone: z.string().describe("The site's IANA time zone"),
  })
  .meta({ id: "DeviceSite" });
export type DeviceSite = z.infer<typeof DeviceSite>;

// One device, with what its check-ins last reported.
export const Device = z
  .object({
    id: z.number().int(),
    name: z.string(),
    site: DeviceSite,
    pairing: DevicePairing,
    pairingExpiresAt: z.iso
      .datetime()
      .nullable()
      .describe("When the waiting code expires; null unless CODE_WAITING"),
    pairedAt: z.iso
      .datetime()
      .nullable()
      .describe("When an iPad last paired with it; null if none ever has"),
    revokedAt: z.iso
      .datetime()
      .nullable()
      .describe("When its token was last revoked; null if it never was"),
    isOnline: z
      .boolean()
      .describe(
        "Paired, and checked in within the online threshold (DEVICE_ONLINE_MINUTES)",
      ),
    lastSeenAt: z.iso
      .datetime()
      .nullable()
      .describe("Its last check-in; null if it hasn't checked in"),
    batteryLevel: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .describe("0 to 1, from its last check-in"),
    isCharging: z.boolean().nullable(),
    appVersion: z.string().nullable(),
    offlineAlertSentAt: z.iso
      .datetime()
      .nullable()
      .describe(
        "When the alert recipients were emailed that it stopped checking in (D95), once per outage; null when they haven't been since its last check-in",
      ),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "Device" });
export type Device = z.infer<typeof Device>;

// GET /api/devices: every device, at every site.
export const DeviceList = z
  .object({
    devices: z.array(Device).describe("By site name, then device name"),
    onlineMinutes: z
      .number()
      .int()
      .describe(
        "A device is online while it has checked in within this many minutes",
      ),
    offlineAlertMinutes: z
      .number()
      .int()
      .describe(
        "The alert recipients are emailed once a paired device hasn't checked in for this many minutes",
      ),
  })
  .meta({ id: "DeviceList" });
export type DeviceList = z.infer<typeof DeviceList>;

// POST /api/devices: a new device at a site, waiting for an iPad.
export const AddDeviceRequest = z
  .strictObject({
    siteId: z.number().int().positive(),
    name: DeviceName,
  })
  .meta({ id: "AddDeviceRequest" });
export type AddDeviceRequest = z.infer<typeof AddDeviceRequest>;

// PATCH /api/devices/:id: a new name.
export const RenameDeviceRequest = z
  .strictObject({ name: DeviceName })
  .meta({ id: "RenameDeviceRequest" });
export type RenameDeviceRequest = z.infer<typeof RenameDeviceRequest>;

// A device with its new pairing code, from adding it or pairing it again.
// The code is shown this once: only its hash is kept.
export const DevicePairingCode = z
  .object({
    device: Device,
    pairingCode: z
      .string()
      .regex(/^\d{6}$/)
      .describe(
        "Six digits, to type on the iPad; it works once, until pairingExpiresAt",
      ),
    pairingExpiresAt: z.iso.datetime(),
  })
  .meta({ id: "DevicePairingCode" });
export type DevicePairingCode = z.infer<typeof DevicePairingCode>;

// The kiosk's side (C3). POST /api/kiosk/pair: the code an admin was shown.
export const KioskPairRequest = z
  .strictObject({
    code: z
      .string()
      .regex(/^\d{6}$/, "A pairing code is six digits.")
      .describe("The six digits from the dashboard"),
  })
  .meta({ id: "KioskPairRequest" });
export type KioskPairRequest = z.infer<typeof KioskPairRequest>;

// The iPad's token, shown this once: it keeps it in the Keychain and sends
// it with every other kiosk request as `Authorization: Bearer <token>`.
export const KioskPairing = z
  .object({
    token: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .describe("32 random bytes, base64url without padding"),
    deviceName: z.string(),
    siteName: z.string().describe("The site's display name"),
  })
  .meta({ id: "KioskPairing" });
export type KioskPairing = z.infer<typeof KioskPairing>;

// The longest app version a check-in can report, e.g. "1.0 (14)".
export const APP_VERSION_MAX = 40;

// POST /api/kiosk/check-in, about once a minute (C4): what the iPad
// reports about itself.
export const KioskCheckInRequest = z
  .strictObject({
    appVersion: plainText({ max: APP_VERSION_MAX })
      .min(1)
      .describe('The app\'s version and build, e.g. "1.0 (14)"'),
    batteryLevel: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .describe("0 to 1, as iOS reports it; null when iOS doesn't know"),
    isCharging: z.boolean().nullable().describe("Null when iOS doesn't know"),
  })
  .meta({ id: "KioskCheckInRequest" });
export type KioskCheckInRequest = z.infer<typeof KioskCheckInRequest>;

// What the kiosk needs to know back: whether to fetch its configuration
// again (D81).
export const KioskCheckIn = z
  .object({
    publishedAt: z.iso
      .datetime()
      .nullable()
      .describe(
        "When the site's setup was last published (D59); null if it never has been",
      ),
    configFingerprint: z
      .string()
      .regex(/^[A-Za-z0-9_-]{22}$/)
      .nullable()
      .describe(
        "A fingerprint of the configuration for the version sent in Kiosk-Config-Version. It changes whenever anything the kiosk shows does, whether published or from HRT: fetch the configuration again when it differs from the last one seen. Null until the site is published",
      ),
  })
  .meta({ id: "KioskCheckIn" });
export type KioskCheckIn = z.infer<typeof KioskCheckIn>;
