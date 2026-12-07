import type { Site } from "@nextreception/contract";
import { SiteSetup } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { KioskSetup } from "./kiosk-config.js";
import { differences, exportSiteSetup, replaceSetup } from "./site-setup.js";

// Publishing a site's setup to its kiosk (brief 2, F5; D59). Admins change
// the tables; Publish stores the whole setup, as a setup file (F2), as what
// the kiosk shows; Discard puts the tables back from it.

const same = (a: SiteSetup, b: SiteSetup) =>
  JSON.stringify(a) === JSON.stringify(b);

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
    setup: SiteSetup.parse(row.setup),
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

// A published setup as the KioskConfig builder takes it, with HRT's active
// departments as they are now (the setup hides some by name).
export function publishedKioskSetup(
  setup: SiteSetup,
  departments: readonly { id: number; name: string }[],
  logoUrl: string | null,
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
    logoUrl,
    buttons: setup.buttons.map((button) => ({
      ...button,
      id: id(button.id),
      fields: button.fields.map((field) => ({ ...field, id: id(field.id) })),
      couriers: button.couriers.map((courier) => ({
        ...courier,
        id: id(courier.id),
      })),
    })),
    departments: departments.map(({ id: departmentId, name }) => ({
      id: departmentId,
      name,
      hidden: hidden.has(name.toLocaleLowerCase("en-AU")),
    })),
  };
}
