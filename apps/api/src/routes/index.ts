import { Router } from "express";
import type { Branding } from "../branding.js";
import type { SignOutCookies } from "../config.js";
import type { Database } from "../db.js";
import type { EventStreams } from "../event-streams.js";
import type { SyncRunner } from "../hrt/runner.js";
import type { Theme } from "../theme.js";
import type { VisitEvents } from "../visit-events.js";
import { awayRoutes } from "./away.js";
import { backupRoutes } from "./backup.js";
import { buttonRoutes } from "./buttons.js";
import { departmentRoutes } from "./departments.js";
import { deviceRoutes } from "./devices.js";
import { hrtSyncRoutes } from "./hrt-sync.js";
import { imageRoutes } from "./images.js";
import { kioskConfigRoutes } from "./kiosk-config.js";
import { meRoutes } from "./me.js";
import { organisationRoutes } from "./organisation.js";
import { peopleRoutes } from "./people.js";
import { personEmailRoutes } from "./person-email.js";
import { routingWarningRoutes } from "./routing-warnings.js";
import { settingsRoutes } from "./settings.js";
import { signOutRoutes } from "./sign-out.js";
import { siteRoutes } from "./sites.js";
import { visitRoutes } from "./visits.js";

export interface RouteDependencies {
  branding: Branding;
  // The organisation's theme for the dashboard and the kiosk preview; none
  // by default.
  theme?: Theme | null;
  // Where the dashboard's Sign out button goes after (SIGN_OUT_URL); none
  // by default.
  signOutUrl?: string | null;
  // The session cookies Sign out clears (SIGN_OUT_COOKIES); none by
  // default, so there's no POST /api/sign-out.
  signOutCookies?: SignOutCookies | null;
  db: Database;
  // Where visitors' photos are kept (FILES_DIR).
  filesDir: string;
  hrtSync: Pick<SyncRunner, "runNow" | "status">;
  // Told when a request queues emails, so the outbox sends them at once.
  onNotificationsQueued?: () => void;
  // The clock, for tests; the real one otherwise.
  now?: () => Date;
  // Told of each change to a visit once it's committed (B1).
  visitEvents?: VisitEvents;
  // GET /api/events, the live updates (B2); absent, there's no stream.
  eventStreams?: EventStreams;
}

// Every dashboard route under /api. Each work package adds its routes here.
export function apiRoutes({
  branding,
  theme = null,
  signOutUrl = null,
  signOutCookies = null,
  db,
  filesDir,
  hrtSync,
  onNotificationsQueued,
  now,
  visitEvents,
  eventStreams,
}: RouteDependencies): Router {
  const router = Router();
  router.use(meRoutes(db));
  if (eventStreams !== undefined) router.use(eventStreams.router);
  router.use(awayRoutes(db, now));
  router.use(backupRoutes(db));
  router.use(personEmailRoutes(db));
  router.use(
    organisationRoutes(branding, theme, signOutUrl, signOutCookies !== null),
  );
  router.use(signOutRoutes(signOutCookies));
  router.use(hrtSyncRoutes(hrtSync));
  router.use(siteRoutes(db));
  router.use(buttonRoutes(db));
  router.use(peopleRoutes(db, now));
  router.use(departmentRoutes(db));
  router.use(kioskConfigRoutes(db, branding, theme));
  router.use(imageRoutes(db, now));
  router.use(deviceRoutes(db));
  router.use(settingsRoutes(db));
  router.use(routingWarningRoutes(db));
  router.use(
    visitRoutes(db, filesDir, onNotificationsQueued, now, visitEvents),
  );
  return router;
}
