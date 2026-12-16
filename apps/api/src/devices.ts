import { createHash, randomBytes, randomInt } from "node:crypto";
import type {
  AddDeviceRequest,
  Device,
  DeviceList,
  DevicePairing,
  DevicePairingCode,
  KioskCheckIn,
  KioskCheckInRequest,
  KioskPairing,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { KioskOrganisation } from "./kiosk-config.js";
import { configFingerprint, publishedKioskConfig } from "./publish.js";
import { readNumberSetting } from "./settings.js";

// Kiosk iPads (brief 3, C2), for admins. An admin adds a device to a site
// and gets a six-digit code; the iPad exchanges it for a token (C3). Only
// hashes of the code and token are kept, and neither ever reaches a log or
// an audit event. A device's life (D70): unpairing revokes its token and
// keeps the device; "Pair again" gives it a new code; it can be deleted
// only while no visit came from it.

// How long a pairing code works (architecture decision 7).
export const PAIRING_CODE_MINUTES = 10;

// SHA-256 as hex, for codes and tokens. The token is long and random, so a
// fast hash is enough for it; the code is protected by its expiry, single
// use and the limit on wrong guesses (D71), not by its hash.
export const hashSecret = (secret: string): string =>
  createHash("sha256").update(secret, "utf8").digest("hex");

type DeviceRow = Prisma.DeviceGetPayload<{ include: { site: true } }>;

const includeSite = { site: true } as const;

function pairingOf(device: DeviceRow, now: Date): DevicePairing {
  if (device.tokenHash !== null) return "PAIRED";
  if (
    device.pairingCodeHash !== null &&
    device.pairingExpiresAt !== null &&
    device.pairingExpiresAt > now
  ) {
    return "CODE_WAITING";
  }
  return "UNPAIRED";
}

const iso = (date: Date | null) => (date === null ? null : date.toISOString());

// A device as the dashboard sees it. Online means paired and checked in
// within `onlineMinutes` (D77).
function toDevice(device: DeviceRow, onlineMinutes: number, now: Date): Device {
  const pairing = pairingOf(device, now);
  return {
    id: device.id,
    name: device.name,
    site: {
      id: device.site.id,
      displayName: device.site.displayName,
      timezone: device.site.timezone,
    },
    pairing,
    pairingExpiresAt:
      pairing === "CODE_WAITING" ? iso(device.pairingExpiresAt) : null,
    pairedAt: iso(device.pairedAt),
    revokedAt: iso(device.revokedAt),
    isOnline:
      pairing === "PAIRED" &&
      device.lastSeenAt !== null &&
      now.getTime() - device.lastSeenAt.getTime() <= onlineMinutes * 60_000,
    lastSeenAt: iso(device.lastSeenAt),
    batteryLevel: device.batteryLevel,
    isCharging: device.isCharging,
    appVersion: device.appVersion,
    offlineAlertSentAt: iso(device.offlineAlertSentAt),
    createdAt: device.createdAt.toISOString(),
  };
}

const noDevice = () =>
  new HttpError("not_found", "There's no device with that id.");

// Every device, by site name, then device name.
export async function listDevices(
  db: Database,
  now = new Date(),
): Promise<DeviceList> {
  const onlineMinutes = await readNumberSetting(db, "DEVICE_ONLINE_MINUTES");
  const offlineAlertMinutes = await readNumberSetting(
    db,
    "DEVICE_OFFLINE_ALERT_MINUTES",
  );
  const devices = await db.device.findMany({
    include: includeSite,
    orderBy: [{ site: { displayName: "asc" } }, { name: "asc" }, { id: "asc" }],
  });
  return {
    devices: devices.map((device) => toDevice(device, onlineMinutes, now)),
    onlineMinutes,
    offlineAlertMinutes,
  };
}

// A new six-digit code no other device is waiting on, and when it expires.
// Codes that have expired are cleared first, so a spent code's hash never
// holds a number back. With a million codes and few waiting, the first try
// almost always finds one; ten in a row taken would mean something's wrong.
async function newPairingCode(
  tx: Prisma.TransactionClient,
  now: Date,
): Promise<{ code: string; hash: string; expiresAt: Date }> {
  await tx.device.updateMany({
    where: { pairingExpiresAt: { lte: now } },
    data: { pairingCodeHash: null, pairingExpiresAt: null },
  });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    const hash = hashSecret(code);
    const taken = await tx.device.findUnique({
      where: { pairingCodeHash: hash },
      select: { id: true },
    });
    if (taken === null) {
      return {
        code,
        hash,
        expiresAt: new Date(now.getTime() + PAIRING_CODE_MINUTES * 60_000),
      };
    }
  }
  throw new Error("No free pairing code after 10 tries");
}

// Adds a device to a site, with a code waiting for an iPad, and its audit
// event, in one transaction.
export async function addDevice(
  db: Database,
  { siteId, name }: AddDeviceRequest,
  actor: string,
  now = new Date(),
): Promise<DevicePairingCode> {
  const onlineMinutes = await readNumberSetting(db, "DEVICE_ONLINE_MINUTES");
  return db.$transaction(async (tx) => {
    const site = await tx.site.findUnique({
      where: { id: siteId },
      select: { id: true },
    });
    if (site === null) {
      throw new HttpError("bad_request", "There's no site with that id.", [
        { path: "siteId", rule: "site_not_found" },
      ]);
    }
    const pairing = await newPairingCode(tx, now);
    const device = await tx.device.create({
      data: {
        siteId,
        name,
        pairingCodeHash: pairing.hash,
        pairingExpiresAt: pairing.expiresAt,
      },
      include: includeSite,
    });
    await recordAudit(tx, {
      actor,
      action: "device.added",
      entity: "Device",
      entityId: device.id,
      summary: `Device "${device.name}" added to site "${device.site.displayName}"`,
      details: { siteId },
    });
    return {
      device: toDevice(device, onlineMinutes, now),
      pairingCode: pairing.code,
      pairingExpiresAt: pairing.expiresAt.toISOString(),
    };
  });
}

// Renames a device. The same name again changes nothing and records
// nothing.
export async function renameDevice(
  db: Database,
  id: number,
  name: string,
  actor: string,
  now = new Date(),
): Promise<Device> {
  const onlineMinutes = await readNumberSetting(db, "DEVICE_ONLINE_MINUTES");
  return db.$transaction(async (tx) => {
    const device = await tx.device.findUnique({
      where: { id },
      include: includeSite,
    });
    if (device === null) throw noDevice();
    if (device.name === name) return toDevice(device, onlineMinutes, now);

    const saved = await tx.device.update({
      where: { id },
      data: { name },
      include: includeSite,
    });
    await recordAudit(tx, {
      actor,
      action: "device.renamed",
      entity: "Device",
      entityId: id,
      summary: `Device "${device.name}" renamed "${name}"`,
      details: { siteId: device.siteId, from: device.name },
    });
    return toDevice(saved, onlineMinutes, now);
  });
}

// A new code for a device ("Pair again"). A token it has is revoked at
// once, so the iPad holding it stops on its next request, and a code still
// waiting is replaced.
export async function pairDeviceAgain(
  db: Database,
  id: number,
  actor: string,
  now = new Date(),
): Promise<DevicePairingCode> {
  const onlineMinutes = await readNumberSetting(db, "DEVICE_ONLINE_MINUTES");
  return db.$transaction(async (tx) => {
    const device = await tx.device.findUnique({
      where: { id },
      select: { tokenHash: true },
    });
    if (device === null) throw noDevice();
    const wasPaired = device.tokenHash !== null;

    const pairing = await newPairingCode(tx, now);
    const saved = await tx.device.update({
      where: { id },
      data: {
        tokenHash: null,
        pairingCodeHash: pairing.hash,
        pairingExpiresAt: pairing.expiresAt,
        ...(wasPaired ? { revokedAt: now } : {}),
      },
      include: includeSite,
    });
    await recordAudit(tx, {
      actor,
      action: "device.code_issued",
      entity: "Device",
      entityId: id,
      summary: wasPaired
        ? `Device "${saved.name}" unpaired, with a new pairing code`
        : `Device "${saved.name}" given a new pairing code`,
      details: { siteId: saved.siteId, wasPaired },
    });
    return {
      device: toDevice(saved, onlineMinutes, now),
      pairingCode: pairing.code,
      pairingExpiresAt: pairing.expiresAt.toISOString(),
    };
  });
}

// Revokes a device's token and cancels a code waiting for it. The device
// stays, to be paired again. One with neither changes nothing and records
// nothing.
export async function unpairDevice(
  db: Database,
  id: number,
  actor: string,
  now = new Date(),
): Promise<Device> {
  const onlineMinutes = await readNumberSetting(db, "DEVICE_ONLINE_MINUTES");
  return db.$transaction(async (tx) => {
    const device = await tx.device.findUnique({
      where: { id },
      include: includeSite,
    });
    if (device === null) throw noDevice();
    const pairing = pairingOf(device, now);
    if (pairing === "UNPAIRED") return toDevice(device, onlineMinutes, now);

    const wasPaired = pairing === "PAIRED";
    const saved = await tx.device.update({
      where: { id },
      data: {
        tokenHash: null,
        pairingCodeHash: null,
        pairingExpiresAt: null,
        ...(wasPaired ? { revokedAt: now } : {}),
      },
      include: includeSite,
    });
    await recordAudit(tx, {
      actor,
      action: "device.unpaired",
      entity: "Device",
      entityId: id,
      summary: wasPaired
        ? `Device "${saved.name}" unpaired`
        : `Device "${saved.name}": its pairing code was cancelled`,
      details: { siteId: saved.siteId, wasPaired },
    });
    return toDevice(saved, onlineMinutes, now);
  });
}

// Deletes a device no visit came from (D70), paired or not: its token goes
// with it. One with visits is refused, to be unpaired instead.
export async function deleteDevice(
  db: Database,
  id: number,
  actor: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const device = await tx.device.findUnique({
      where: { id },
      include: { site: true, _count: { select: { visits: true } } },
    });
    if (device === null) throw noDevice();
    if (device._count.visits > 0) {
      throw new HttpError(
        "conflict",
        "Visitors have signed in on this device, so it stays on record. Unpair it instead.",
        [{ path: "", rule: "device_has_visits" }],
      );
    }
    await tx.device.delete({ where: { id } });
    await recordAudit(tx, {
      actor,
      action: "device.deleted",
      entity: "Device",
      entityId: id,
      summary: `Device "${device.name}" deleted from site "${device.site.displayName}"`,
      details: { siteId: device.siteId, wasPaired: device.tokenHash !== null },
    });
  });
}

// The audit log's actor for something a device did itself.
export const deviceActor = (id: number) => `device:${String(id)}`;

// Pairs the iPad holding `code` (C3): the device waiting on it, if the code
// hasn't expired, gets a new token, and the code is used up. Null for a
// code that's wrong, used or expired. Claiming the code and setting the
// token is one update, so two iPads sending the same code can't both pair.
// What the last iPad reported is cleared, so the new one's check-ins start
// afresh.
export async function pairDevice(
  db: Database,
  code: string,
  now = new Date(),
): Promise<KioskPairing | null> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSecret(token);
  return db.$transaction(async (tx) => {
    const claimed = await tx.device.updateMany({
      where: {
        pairingCodeHash: hashSecret(code),
        pairingExpiresAt: { gt: now },
      },
      data: {
        tokenHash,
        pairingCodeHash: null,
        pairingExpiresAt: null,
        pairedAt: now,
        lastSeenAt: null,
        appVersion: null,
        batteryLevel: null,
        isCharging: null,
        offlineAlertSentAt: null,
      },
    });
    if (claimed.count === 0) return null;

    const device = await tx.device.findUniqueOrThrow({
      where: { tokenHash },
      include: includeSite,
    });
    await recordAudit(tx, {
      actor: deviceActor(device.id),
      action: "device.paired",
      entity: "Device",
      entityId: device.id,
      summary: `Device "${device.name}" paired with an iPad`,
      details: { siteId: device.siteId },
    });
    return {
      token,
      deviceName: device.name,
      siteName: device.site.displayName,
    };
  });
}

// The paired device a token belongs to, or null. An unpaired device has no
// token, so a revoked one names nothing from the moment it's revoked.
export async function deviceForToken(
  db: DatabaseClient,
  token: string,
): Promise<{ id: number; siteId: number } | null> {
  return db.device.findUnique({
    where: { tokenHash: hashSecret(token) },
    select: { id: true, siteId: true },
  });
}

// The one-minute check-in (C4): records what the iPad reports and when, and
// answers with when its site's setup was last published and the
// fingerprint of the configuration it would fetch now, for the version it
// reads (D81), so it knows when to fetch it again. No audit event: it's not
// a change anyone made. A check-in ends an outage, so the next one is
// emailed about again (D95). Null if the device was unpaired since its
// token was checked.
export async function checkIn(
  db: Database,
  device: { id: number; siteId: number },
  report: KioskCheckInRequest,
  {
    organisation,
    version,
  }: { organisation: KioskOrganisation; version: number },
  now = new Date(),
): Promise<KioskCheckIn | null> {
  const updated = await db.device.updateMany({
    where: { id: device.id, tokenHash: { not: null } },
    data: {
      lastSeenAt: now,
      appVersion: report.appVersion,
      batteryLevel: report.batteryLevel,
      isCharging: report.isCharging,
      offlineAlertSentAt: null,
    },
  });
  if (updated.count === 0) return null;
  const [published, config] = await Promise.all([
    db.publishedSiteSetup.findUnique({
      where: { siteId: device.siteId },
      select: { publishedAt: true },
    }),
    publishedKioskConfig(db, device.siteId, organisation, version),
  ]);
  return {
    publishedAt: iso(published?.publishedAt ?? null),
    configFingerprint: config === null ? null : configFingerprint(config),
  };
}
