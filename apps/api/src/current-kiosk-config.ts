import { type KioskConfig, imagePath } from "@nextreception/contract";
import { listButtons } from "./buttons.js";
import type { Database } from "./db.js";
import { listSiteDepartments } from "./departments.js";
import { type KioskOrganisation, buildKioskConfig } from "./kiosk-config.js";
import { getSite } from "./sites.js";

// A site's kiosk configuration from its setup as it is now, unpublished
// changes and all (D59): what an admin's preview draws and Kiosk setup's
// Try it uses, for the version asked for (D57). An unknown site is
// getSite's 404.
export async function currentKioskConfig(
  db: Database,
  siteId: number,
  organisation: KioskOrganisation,
  version: number,
): Promise<KioskConfig> {
  const site = await getSite(db, siteId);
  const { buttons } = await listButtons(db, siteId);
  // A department with no active HRT manager based at the site is off its
  // kiosk (D84, D86), as one the site hides is.
  const departments = (await listSiteDepartments(db, siteId)).departments
    .filter((department) => department.hasManagerAtSite)
    .map(({ id, name, hidden }) => ({ id, name, hidden }));
  return buildKioskConfig(
    { site, organisation, imageUrl: imagePath, buttons, departments },
    version,
  );
}
