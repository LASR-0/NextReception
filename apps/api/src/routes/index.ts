import { Router } from "express";
import type { Branding } from "../branding.js";
import type { Database } from "../db.js";
import type { SyncRunner } from "../hrt/runner.js";
import { awayRoutes } from "./away.js";
import { backupRoutes } from "./backup.js";
import { buttonRoutes } from "./buttons.js";
import { departmentRoutes } from "./departments.js";
import { deviceRoutes } from "./devices.js";
import { hrtSyncRoutes } from "./hrt-sync.js";
import { kioskConfigRoutes } from "./kiosk-config.js";
import { meRoutes } from "./me.js";
import { organisationRoutes } from "./organisation.js";
import { peopleRoutes } from "./people.js";
import { personEmailRoutes } from "./person-email.js";
import { routingWarningRoutes } from "./routing-warnings.js";
import { settingsRoutes } from "./settings.js";
import { siteRoutes } from "./sites.js";
import { visitRoutes } from "./visits.js";

export interface RouteDependencies {
  branding: Branding;
  db: Database;
  // Where visitors' photos are kept (FILES_DIR).
  filesDir: string;
  hrtSync: Pick<SyncRunner, "runNow" | "status">;
  // Told when a request queues emails, so the outbox sends them at once.
  onNotificationsQueued?: () => void;
  // The clock, for tests; the real one otherwise.
  now?: () => Date;
}

// Every dashboard route under /api. Each work package adds its routes here.
export function apiRoutes({
  branding,
  db,
  filesDir,
  hrtSync,
  onNotificationsQueued,
  now,
}: RouteDependencies): Router {
  const router = Router();
  router.use(meRoutes(db));
  router.use(awayRoutes(db, now));
  router.use(backupRoutes(db));
  router.use(personEmailRoutes(db));
  router.use(organisationRoutes(branding));
  router.use(hrtSyncRoutes(hrtSync));
  router.use(siteRoutes(db));
  router.use(buttonRoutes(db));
  router.use(peopleRoutes(db));
  router.use(departmentRoutes(db));
  router.use(kioskConfigRoutes(db, branding));
  router.use(deviceRoutes(db));
  router.use(settingsRoutes(db));
  router.use(routingWarningRoutes(db));
  router.use(visitRoutes(db, filesDir, onNotificationsQueued, now));
  return router;
}
