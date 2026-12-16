import { createHash } from "node:crypto";
import type { KioskConfig, Site } from "@nextreception/contract";
import { SiteSetup, kioskImagePath } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import {
  type KioskOrganisation,
  type KioskSetup,
  buildKioskConfig,
} from "./kiosk-config.js";
import { differences, exportSiteSetup, replaceSetup } from "./site-setup.js";

// Publishing a site's setup to its kiosk (brief 2, F5; D59). Admins change
// the tables; Publish stores the whole setup, as a setup file (F2), as what
// the kiosk shows; Discard puts the tables back from it.

const same = (a: SiteSetup, b: SiteSetup) =>
  JSON.stringify(a) === JSON.stringify(b);

// Setups published before D84 gave departments their own contacts, and
// listed a department that had some even when it wasn't hidden. As the
// setup is read, the lists are dropped and only hidden departments kept, as
// an export now writes them, so the snapshot still parses and compares
// equal to an export of the same setup.
function withoutContacts(setup: unknown): unknown {
  if (typeof setup !== "object" || setup === null) return setup;
  const { departments } = setup as { departments?: unknown };
  if (!Array.isArray(departments)) return setup;
  return {
    ...setup,
    departments: departments.flatMap((department: unknown) => {
      if (typeof department !== "object" || department === null) {
        return [department];
      }
      const { contacts, ...rest } = department as {
        contacts?: unknown;
        hidden?: unknown;
      };
      if (contacts === undefined) return [department];
      return rest.hidden === false ? [] : [rest];
    }),
  };
}

// The site's published setup, or null if it has never been published.
export async function publishedSetup(
  client: DatabaseClient,
  siteId: number,
): Promise<{ setup: SiteSetup; at: Date; by: string } | null> {
  const row = await client.publishedSiteSetup.findUnique({
    where: { siteId },
  });
  if (row === null) return null;
  return {
    setup: SiteSetup.parse(withoutContacts(row.setup)),
    at: row.publishedAt,
    by: row.publishedBy,
  };
}

// What a site says about publishing: when, by whom, and whether its setup
// has changed since. Someone's email changing in HRT counts as a change,
// as the published setup names them by it.
export async function publishState(
  client: DatabaseClient,
  siteId: number,
): Promise<
  Pick<Site, "publishedAt" | "publishedBy" | "hasUnpublishedChanges">
> {
  const published = await publishedSetup(client, siteId);
  if (published === null) {
    return {
      publishedAt: null,
      publishedBy: null,
      hasUnpublishedChanges: true,
    };
  }
  const current = await exportSiteSetup(client, siteId);
  return {
    publishedAt: published.at.toISOString(),
    publishedBy: published.by,
    hasUnpublishedChanges: !same(current, published.setup),
  };
}

// Stores the site's setup as it is now as what its kiosk shows, with one
// audit event. With nothing changed since the last publish, it changes
// nothing and records nothing.
export async function publishSite(
  db: Database,
  siteId: number,
  actor: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const current = await exportSiteSetup(tx, siteId);
    const published = await publishedSetup(tx, siteId);
    if (published !== null && same(current, published.setup)) return;

    const data = {
      setup: JSON.parse(JSON.stringify(current)) as Prisma.InputJsonValue,
      publishedAt: new Date(),
      publishedBy: actor,
    };
    await tx.publishedSiteSetup.upsert({
      where: { siteId },
      create: { ...data, siteId },
      update: data,
    });
    await recordAudit(tx, {
      actor,
      action: "site.published",
      entity: "Site",
      entityId: siteId,
      summary: `Site "${current.settings.displayName}" published to its kiosk`,
      details: {
        buttons: current.buttons.length,
        changes:
          published === null
            ? "first publish"
            : differences(published.setup, current).join("; "),
      },
    });
  });
}

// Puts the site's setup back as it was last published, with one audit
// event: buttons, questions and couriers deleted since are made again with
// their ids. With nothing changed, it changes nothing and records nothing.
// If what was published can't be put back (a department HRT has since made
// inactive, an email no one has now), it's refused, naming why.
export async function discardChanges(
  db: Database,
  siteId: number,
  actor: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const current = await exportSiteSetup(tx, siteId);
    const published = await publishedSetup(tx, siteId);
    if (published === null) {
      throw new HttpError(
        "conflict",
        "This site hasn't been published, so there's nothing to go back to.",
        [{ path: "", rule: "not_published" }],
      );
    }
    if (same(current, published.setup)) return;

    try {
      await replaceSetup(tx, siteId, published.setup, { restore: true });
    } catch (error) {
      if (error instanceof HttpError && error.code === "bad_request") {
        throw new HttpError(
          "conflict",
          `What was published can't be put back: ${error.message}`,
          error.details,
        );
      }
      throw error;
    }
    await recordAudit(tx, {
      actor,
      action: "site.discarded",
      entity: "Site",
      entityId: siteId,
      summary: `Site "${current.settings.displayName}": unpublished changes discarded`,
      details: { changes: differences(current, published.setup).join("; ") },
    });
  });
}

// The departments a site's kiosk can offer, as HRT has them now: active,
// with an active manager based at the site's location to tell (D84, D86: a
// manager at another site is never told). The setup hides some of these by
// name.
export const kioskDepartments = (client: DatabaseClient, locationId: number) =>
  client.department.findMany({
    where: {
      isActive: true,
      managers: { some: { person: { isActive: true, locationId } } },
    },
    select: { id: true, name: true },
  });

// A site's zone, end-of-day sign-out and reminder time, as published (as
// the kiosk and its visits go by), or as set if it has never been
// published.
export interface SiteClock {
  timezone: string;
  endOfDaySignOut: string;
  signOutReminderAt: string | null;
}

export async function siteClock(
  client: DatabaseClient,
  siteId: number,
): Promise<SiteClock> {
  const published = await publishedSetup(client, siteId);
  if (published !== null) {
    const { timezone, endOfDaySignOut, signOutReminderAt } =
      published.setup.settings;
    return { timezone, endOfDaySignOut, signOutReminderAt };
  }
  return client.site.findUniqueOrThrow({
    where: { id: siteId },
    select: { timezone: true, endOfDaySignOut: true, signOutReminderAt: true },
  });
}

// The location a site is for, which decides who answers for its
// departments (D86).
export const siteLocationId = async (
  client: DatabaseClient,
  siteId: number,
): Promise<number> =>
  (
    await client.site.findUniqueOrThrow({
      where: { id: siteId },
      select: { locationId: true },
    })
  ).locationId;

// A published setup as the KioskConfig builder takes it, with HRT's
// departments as kioskDepartments gives them (the setup hides some by
// name).
export function publishedKioskSetup(
  setup: SiteSetup,
  departments: readonly { id: number; name: string }[],
  organisation: KioskOrganisation,
  imageUrl: (id: number) => string = kioskImagePath,
): KioskSetup {
  const id = (value: number | undefined) => {
    if (value === undefined) throw new Error("A published setup has every id");
    return value;
  };
  const hidden = new Set(
    setup.departments
      .filter((department) => department.hidden)
      .map((department) => department.name.toLocaleLowerCase("en-AU")),
  );
  return {
    site: setup.settings,
    organisation,
    imageUrl,
    buttons: setup.buttons.map((button) => ({
      ...button,
      id: id(button.id),
      directionsImageId: button.directionsImageId ?? null,
      fields: button.fields.map((field) => ({ ...field, id: id(field.id) })),
      couriers: button.couriers.map((courier) => ({
        ...courier,
        id: id(courier.id),
        logoImageId: courier.logoImageId ?? null,
      })),
    })),
    departments: departments.map(({ id: departmentId, name }) => ({
      id: departmentId,
      name,
      hidden: hidden.has(name.toLocaleLowerCase("en-AU")),
    })),
  };
}

// Why a kiosk at a site never published can't show anything or sign anyone
// in.
export const NOT_PUBLISHED =
  "This site's kiosk setup hasn't been published yet. Ask an admin to publish it.";

// What a site's kiosk shows, for the configuration version it reads (D57):
// its published setup, with HRT's active departments as they are now.
// Images by the kiosk's route, unless the reader is an admin's preview.
// Null until the site is first published.
export async function publishedKioskConfig(
  client: DatabaseClient,
  siteId: number,
  organisation: KioskOrganisation,
  version: number,
  imageUrl: (id: number) => string = kioskImagePath,
): Promise<KioskConfig | null> {
  const published = await publishedSetup(client, siteId);
  if (published === null) return null;
  const departments = await kioskDepartments(
    client,
    await siteLocationId(client, siteId),
  );
  return buildKioskConfig(
    publishedKioskSetup(published.setup, departments, organisation, imageUrl),
    version,
  );
}

// A short fingerprint of a configuration (D81): it changes whenever
// anything the kiosk would show does, published or synced from HRT, so the
// one-minute check-in can say when to fetch it again. The builder makes
// the same configuration with its keys in the same order every time, so
// its JSON is a fair thing to hash. 22 base64url characters: 132 bits.
export const configFingerprint = (config: KioskConfig): string =>
  createHash("sha256")
    .update(JSON.stringify(config), "utf8")
    .digest("base64url")
    .slice(0, 22);
