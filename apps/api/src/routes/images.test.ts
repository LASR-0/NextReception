import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Button,
  DevicePairingCode,
  ErrorResponse,
  KioskConfig,
  KioskPairing,
  type SaveButtonRequest,
  UploadedImage,
} from "@nextreception/contract";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { HttpError } from "../errors.js";
import { UNUSED_IMAGE_MS } from "../images.js";
import { createLogger } from "../logger.js";
import { createPairingGuard } from "../pairing-guard.js";
import { RateLimiter } from "../rate-limit.js";
import { seedSettings } from "../settings.js";
import { exportSiteSetup, importSiteSetup } from "../site-setup.js";
import { NEW_SITE_DEFAULTS } from "../sites.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";
import { kioskRoutes } from "./kiosk.js";

// Images an admin uploads for the kiosk (Luke, 15 Dec): a courier's logo
// and a delivery's directions photo, through the whole app as the
// dashboard and an iPad reach it. Every site, person, courier and image is
// invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 102_400,
  logLevel: "info",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(),
  superUserEmails: new Set(),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  organisationThemeFile: null,
  signOutUrl: null,
  signOutCookies: null,
  dashboardDir: null,
  filesDir: "/unused-files",
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};

const logger = createLogger({ level: "error", write: () => undefined });
const noSync = {
  runNow: () => false,
  status: () =>
    Promise.resolve({
      running: false,
      runningSince: null,
      lastSucceededAt: null,
      lastRun: null,
    }),
};

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
// The API's clock, for the day an unused image is kept.
let now = new Date("2026-12-15T00:00:00Z");
let siteId = 0;
let personId = 0;
let token = "";

const viaCaddy = (
  method: string,
  path: string,
  { body, headers = {} }: { body?: unknown; headers?: Record<string, string> },
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const as = (email: string) => (method: string, path: string, body?: unknown) =>
  viaCaddy(method, path, {
    body,
    headers: { "X-User-Email": email, "Sec-Fetch-Site": "same-origin" },
  });
const asAdmin = as("admin@example.org");

const fromKiosk = (path: string) =>
  viaCaddy("GET", path, {
    headers: { Authorization: `Bearer ${token}`, "Kiosk-Config-Version": "1" },
  });

// A transparent logo, wider than a logo is kept.
const aLogo = () =>
  sharp({
    create: {
      width: 1000,
      height: 400,
      channels: 4,
      background: { r: 200, g: 30, b: 30, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();

// A phone's photo: on its side (EXIF orientation 6), with metadata that
// mustn't be kept.
const aPhoto = () =>
  sharp({
    create: { width: 3000, height: 1500, channels: 3, background: "#336699" },
  })
    .jpeg()
    .withExif({ IFD0: { Copyright: "Example private note" } })
    .withMetadata({ orientation: 6 })
    .toBuffer();

async function upload(kind: string, file: Buffer): Promise<UploadedImage> {
  const response = await asAdmin("POST", "/api/images", {
    kind,
    data: file.toString("base64"),
  });
  expect(response.status).toBe(201);
  return UploadedImage.parse(await response.json());
}

async function refusedUpload(
  body: unknown,
  status = 400,
): Promise<{ path: string; rule: string }[]> {
  const response = await asAdmin("POST", "/api/images", body);
  expect(response.status).toBe(status);
  return ErrorResponse.parse(await response.json()).error.details ?? [];
}

const question = (
  type: SaveButtonRequest["fields"][number]["type"],
): SaveButtonRequest["fields"][number] => ({
  type,
  title: "A question",
  placeholder: null,
  required: true,
  isActive: true,
});

const delivery = (
  logoImageId: number | null,
  directionsImageId: number | null,
): SaveButtonRequest => ({
  type: "DELIVERY",
  internalName: "Deliveries",
  label: "Delivering something",
  description: "Parcels and freight",
  iconPreset: "PACKAGE",
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Thanks",
  thanksBody: "Leave it on the bench.",
  returningVisitors: false,
  deliveryDirections: "Round the back, to the roller door.",
  directionsImageId,
  fields: [question("COURIER")],
  couriers: [
    {
      name: "Example Freight",
      routing: "DISPATCH",
      isActive: true,
      logoImageId,
    },
  ],
  recipients: [{ kind: "PERSON", personId, role: "RECIPIENT" }],
});

async function saveDelivery(
  body: SaveButtonRequest,
  buttonId?: number,
): Promise<Response> {
  return buttonId === undefined
    ? asAdmin("POST", `/api/sites/${String(siteId)}/buttons`, body)
    : asAdmin("PUT", `/api/buttons/${String(buttonId)}`, body);
}

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  siteId = (
    await db.site.create({
      data: {
        ...NEW_SITE_DEFAULTS,
        locationId: location.id,
        displayName: "North Office",
        timezone: "Australia/Brisbane",
      },
    })
  ).id;
  const department = await db.department.create({
    data: { hrtId: 10, name: "Dispatch", level: 0, isActive: true, syncedAt },
  });
  personId = (
    await db.person.create({
      data: {
        hrtId: 100,
        firstName: "Sam",
        lastName: "Example",
        legalFirstName: "Sam",
        legalLastName: "Example",
        title: "Storeperson",
        departmentId: department.id,
        locationId: location.id,
        isActive: true,
        mobile: "0400 000 000",
        derivedEmail: "sam.example@example.org",
        syncedAt,
      },
    })
  ).id;

  const branding = { name: "Example Org", logo: null };
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding,
    db,
    hrtSync: noSync,
    now: () => now,
  });
  const kiosk = kioskRoutes({
    branding,
    db,
    filesDir: config.filesDir,
    limiter: new RateLimiter(logger, () => 0),
    pairingGuard: createPairingGuard({ logger }),
  });
  server = createApp(config, { logger, api, kiosk }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  const added = await asAdmin("POST", "/api/devices", {
    siteId,
    name: "Front desk",
  });
  const { pairingCode } = DevicePairingCode.parse(await added.json());
  const paired = await viaCaddy("POST", "/api/kiosk/pair", {
    body: { code: pairingCode },
  });
  token = KioskPairing.parse(await paired.json()).token;
});

afterAll(async () => {
  server.close();
  await testDb.close();
});

describe("POST /api/images", () => {
  test("keeps a logo as PNG, fitted to 512 px, its transparency kept", async () => {
    const logo = await upload("COURIER_LOGO", await aLogo());
    expect(logo).toMatchObject({ kind: "COURIER_LOGO", width: 512 });
    expect(logo.url).toBe(`/api/images/${String(logo.id)}`);

    const fetched = await asAdmin("GET", logo.url);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    expect(fetched.headers.get("cache-control")).toContain("immutable");
    const kept = await sharp(
      Buffer.from(await fetched.arrayBuffer()),
    ).metadata();
    expect(kept).toMatchObject({
      format: "png",
      width: 512,
      height: 205,
      hasAlpha: true,
    });
  });

  test("keeps a photo as JPEG, upright, fitted to 1600 px, with no metadata", async () => {
    const photo = await upload("DIRECTIONS_PHOTO", await aPhoto());
    // Turned upright: taller than wide.
    expect(photo).toMatchObject({ width: 800, height: 1600 });
    const fetched = await asAdmin("GET", photo.url);
    expect(fetched.headers.get("content-type")).toBe("image/jpeg");
    const bytes = Buffer.from(await fetched.arrayBuffer());
    const kept = await sharp(bytes).metadata();
    expect(kept.format).toBe("jpeg");
    expect(kept.exif).toBeUndefined();
    expect(kept.orientation).toBeUndefined();
    expect(bytes.includes("Example private note")).toBe(false);
  });

  test("refuses what isn't a PNG, JPEG or WebP image, or is too large", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
    );
    const gif = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#000000" },
    })
      .gif()
      .toBuffer();
    for (const file of [svg, gif, Buffer.from("not an image at all")]) {
      expect(
        await refusedUpload({
          kind: "COURIER_LOGO",
          data: file.toString("base64"),
        }),
      ).toEqual([{ path: "data", rule: "image_not_supported" }]);
    }
    expect(
      await refusedUpload({ kind: "COURIER_LOGO", data: "not base64!" }),
    ).toEqual([{ path: "data", rule: "image_unreadable" }]);
    // Just over 8 MB once decoded, so refused before it is.
    const justOver = "A".repeat(Math.ceil((8 * 1024 * 1024) / 3) * 4 + 4);
    expect(
      await refusedUpload({ kind: "DIRECTIONS_PHOTO", data: justOver }),
    ).toEqual([{ path: "data", rule: "image_too_large" }]);
    // Well over: the body itself is too large.
    await refusedUpload(
      { kind: "DIRECTIONS_PHOTO", data: `${justOver}${justOver}` },
      413,
    );
    expect(
      await refusedUpload({ kind: "BACKGROUND", data: "AAAA" }),
    ).toMatchObject([{ path: "kind" }]);
  });

  test("is for admins", async () => {
    const staff = as("someone@example.org");
    const file = (await aLogo()).toString("base64");
    expect(
      (await staff("POST", "/api/images", { kind: "COURIER_LOGO", data: file }))
        .status,
    ).toBe(403);
    const logo = await upload("COURIER_LOGO", await aLogo());
    expect((await staff("GET", logo.url)).status).toBe(403);
    expect((await asAdmin("GET", "/api/images/999999")).status).toBe(404);
  });
});

describe("images on a delivery button", () => {
  test("are saved with it, by kind, on a delivery only", async () => {
    const logo = await upload("COURIER_LOGO", await aLogo());
    const photo = await upload("DIRECTIONS_PHOTO", await aPhoto());

    const saved = await saveDelivery(delivery(logo.id, photo.id));
    expect(saved.status).toBe(201);
    const button = Button.parse(await saved.json());
    expect(button.directionsImageId).toBe(photo.id);
    expect(button.couriers[0]?.logoImageId).toBe(logo.id);

    const refused = async (body: SaveButtonRequest) => {
      const response = await saveDelivery(body);
      expect(response.status).toBe(400);
      return (
        ErrorResponse.parse(await response.json()).error.details ?? []
      ).map((d) => d.rule);
    };
    // The wrong kind each way, and one there's no image with.
    expect(await refused(delivery(photo.id, logo.id))).toEqual([
      "image_wrong_kind",
      "image_wrong_kind",
    ]);
    expect(await refused(delivery(999_999, null))).toEqual(["image_not_found"]);
    expect(
      await refused({
        ...delivery(null, photo.id),
        type: "NOTIFY",
        deliveryDirections: null,
        fields: [question("FULL_NAME")],
        couriers: [],
      }),
    ).toEqual(["directions_only_on_delivery"]);

    // A copy uses the same images: they never change.
    const copied = await asAdmin(
      "POST",
      `/api/buttons/${String(button.id)}/copy`,
      { siteId },
    );
    const copy = Button.parse(await copied.json());
    expect(copy.directionsImageId).toBe(photo.id);
    expect(copy.couriers[0]?.logoImageId).toBe(logo.id);
    await asAdmin("DELETE", `/api/buttons/${String(copy.id)}`);
  });

  test("reach the kiosk once published, by its own route, and nothing else does", async () => {
    const logo = await upload("COURIER_LOGO", await aLogo());
    const photo = await upload("DIRECTIONS_PHOTO", await aPhoto());
    const saved = Button.parse(
      await (await saveDelivery(delivery(logo.id, photo.id))).json(),
    );

    // The preview, from the setup as it is now, by the dashboard's route.
    const preview = KioskConfig.parse(
      await (
        await asAdmin("GET", `/api/sites/${String(siteId)}/kiosk-config`)
      ).json(),
    );
    expect(preview.buttons.find((b) => b.id === saved.id)).toMatchObject({
      directionsPhotoUrl: `/api/images/${String(photo.id)}`,
      couriers: [{ logoUrl: `/api/images/${String(logo.id)}` }],
    });

    // Not on the kiosk until published.
    const kioskLogo = `/api/kiosk/images/${String(logo.id)}`;
    expect((await fromKiosk(kioskLogo)).status).toBe(404);
    expect(
      (await asAdmin("POST", `/api/sites/${String(siteId)}/publish`)).status,
    ).toBe(200);

    const config = KioskConfig.parse(
      await (await fromKiosk("/api/kiosk/config")).json(),
    );
    expect(config.buttons.find((b) => b.id === saved.id)).toMatchObject({
      directionsPhotoUrl: `/api/kiosk/images/${String(photo.id)}`,
      couriers: [{ logoUrl: kioskLogo }],
    });
    const fetched = await fromKiosk(kioskLogo);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    expect(
      (await fromKiosk(`/api/kiosk/images/${String(photo.id)}`)).status,
    ).toBe(200);

    // An image the published setup doesn't use, and no token.
    const other = await upload("COURIER_LOGO", await aLogo());
    expect(
      (await fromKiosk(`/api/kiosk/images/${String(other.id)}`)).status,
    ).toBe(404);
    expect((await viaCaddy("GET", kioskLogo, {})).status).toBe(401);

    // A logo changed since publishing counts as a change to publish.
    const replaced = await upload("COURIER_LOGO", await aLogo());
    const changed = delivery(replaced.id, photo.id);
    changed.couriers = changed.couriers.map((courier, i) => ({
      ...courier,
      id: saved.couriers[i]?.id,
    }));
    expect((await saveDelivery(changed, saved.id)).status).toBe(200);
    const site = (await (
      await asAdmin("GET", `/api/sites/${String(siteId)}`)
    ).json()) as { hasUnpublishedChanges: boolean };
    expect(site.hasUnpublishedChanges).toBe(true);
  });

  test("a setup file can't name an image this server hasn't got", async () => {
    const setup = await exportSiteSetup(db, siteId);
    const withMissing = {
      ...setup,
      buttons: setup.buttons.map((button) =>
        button.type === "DELIVERY"
          ? { ...button, directionsImageId: 999_999 }
          : button,
      ),
    };
    const refused = await importSiteSetup(
      db,
      siteId,
      withMissing,
      "admin@example.org",
      { apply: false },
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(HttpError);
    expect(
      (refused as HttpError).details?.map((detail) => detail.rule),
    ).toContain("image_not_found");
  });
});

test("an image nothing uses is deleted a day after it was uploaded, and one a published setup uses is kept", async () => {
  // Published with one logo, then changed to another: the kiosk still
  // shows the first until the next publish, and Discard would put it back.
  const published = await upload("COURIER_LOGO", await aLogo());
  const saved = Button.parse(
    await (await saveDelivery(delivery(published.id, null))).json(),
  );
  expect(
    (await asAdmin("POST", `/api/sites/${String(siteId)}/publish`)).status,
  ).toBe(200);
  const current = await upload("COURIER_LOGO", await aLogo());
  const changed = delivery(current.id, null);
  changed.couriers = changed.couriers.map((courier, i) => ({
    ...courier,
    id: saved.couriers[i]?.id,
  }));
  expect((await saveDelivery(changed, saved.id)).status).toBe(200);
  const unused = await upload("DIRECTIONS_PHOTO", await aPhoto());

  // Not yet a day: everything is kept.
  now = new Date(now.getTime() + UNUSED_IMAGE_MS - 60_000);
  await upload("COURIER_LOGO", await aLogo());
  expect((await asAdmin("GET", unused.url)).status).toBe(200);

  now = new Date(now.getTime() + 2 * 60_000);
  await upload("COURIER_LOGO", await aLogo());
  expect((await asAdmin("GET", unused.url)).status).toBe(404);
  expect((await asAdmin("GET", published.url)).status).toBe(200);
  expect((await asAdmin("GET", current.url)).status).toBe(200);
});
