// The API's entry point: check the settings, open the database, check the
// settings stored there, then serve.
import { createAdminAlerts } from "./admin-alerts.js";
import { createApp } from "./app.js";
import { autoSignOutTask } from "./auto-sign-out.js";
import { checkBackupDir, createBackupRunner } from "./backup.js";
import { loadBranding } from "./branding.js";
import {
  ConfigError,
  exitIfConfigError,
  loadConfigOrExit,
  orExitOnConfigError,
} from "./config.js";
import {
  type Database,
  checkDatabaseFile,
  databaseAnswers,
  openDatabase,
} from "./db.js";
import { checkDashboardDir } from "./dashboard.js";
import { deviceOfflineTask } from "./device-offline.js";
import { createEmailChannel, createSmtpTransport } from "./email.js";
import { createErrorAlert } from "./error-alert.js";
import { createHrtClient } from "./hrt/client.js";
import { createSyncRunner } from "./hrt/runner.js";
import { hostLinkActions } from "./link-actions.js";
import { createLogger, errorFields } from "./logger.js";
import { pendingMigrations } from "./migrate.js";
import { createComposer } from "./notification-emails.js";
import { createOutbox } from "./outbox.js";
import { createPairingGuard } from "./pairing-guard.js";
import { checkFilesDir } from "./photos.js";
import { RateLimiter } from "./rate-limit.js";
import { apiRoutes } from "./routes/index.js";
import { kioskRoutes } from "./routes/kiosk.js";
import { linkRoutes } from "./routes/links.js";
import { reminderTask } from "./reminders.js";
import { createScheduler } from "./scheduler.js";
import { seedSettings } from "./settings.js";
import { loadTheme } from "./theme.js";
import { VisitEvents } from "./visit-events.js";
import { createEventStreams } from "./event-streams.js";

// Before the logger exists, so problems go to stderr as plain text.
const config = loadConfigOrExit(process.env);
const branding = orExitOnConfigError(() => loadBranding(config));
const theme = orExitOnConfigError(() =>
  loadTheme(config.organisationThemeFile),
);
orExitOnConfigError(() => {
  checkDatabaseFile(config.databaseFile);
  if (config.dashboardDir !== null) checkDashboardDir(config.dashboardDir);
  if (config.backup !== null) checkBackupDir(config.backup.dir);
  checkFilesDir(config.filesDir);
});
const logger = createLogger({ level: config.logLevel });

// Anything that escapes every handler leaves the process in an unknown
// state: log it as a JSON line and exit, and Docker restarts the container.
process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception, exiting", errorFields(error));
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection, exiting", errorFields(reason));
  process.exit(1);
});

// A file that isn't a database, or settings SQLite won't apply, stop the
// API before it takes any request.
let db: Database;
try {
  db = await openDatabase(config.databaseFile);
} catch (error) {
  logger.error("Couldn't open the database", errorFields(error));
  process.exit(1);
}

// A database behind the committed migrations would fail part-way, on a
// missing table: stop before anything reads one. The container has just
// migrated (start.ts), so there this finds nothing.
try {
  const pending = await pendingMigrations(db);
  if (pending.length > 0) {
    logger.error("The database needs migrating before the API can start", {
      count: pending.length,
      migrations: pending.join(", "),
      fix: "pnpm --filter @nextreception/api db:migrate",
    });
    await db.$disconnect();
    process.exit(1);
  }
} catch (error) {
  logger.error("Couldn't check the database's migrations", errorFields(error));
  await db.$disconnect();
  process.exit(1);
}

// The admin-changeable settings: each must have a valid value, from the
// database or, the first time, the environment.
try {
  await seedSettings(db, process.env, logger);
} catch (error) {
  await db.$disconnect();
  if (error instanceof ConfigError) exitIfConfigError(error);
  logger.error("Couldn't load the settings", errorFields(error));
  process.exit(1);
}

// D92's admin alerts by email (H2), queued for the outbox.
const adminAlerts = createAdminAlerts({
  db,
  adminEmails: config.adminEmails,
  logger,
  onQueued: () => outbox?.wake(),
});

const hrtSync = createSyncRunner({
  db,
  client: createHrtClient({ baseUrl: config.hrtUrl, apiKey: config.hrtApiKey }),
  logger,
  onFailed: async ({ reason, message }) => {
    await adminAlerts.raise({ kind: "HRT_SYNC_FAILED", reason, message });
  },
});

// The daily backup (backup.ts), when BACKUP_DIR is set.
const backups =
  config.backup === null
    ? null
    : createBackupRunner({
        databaseFile: config.databaseFile,
        backup: config.backup,
        logger,
        onFailed: async () => {
          await adminAlerts.raise({ kind: "BACKUP_FAILED" });
        },
      });

const serverErrors = createErrorAlert({ logger });

// The outbox (brief 4, D98), when there's a relay to send through. Without
// SMTP_HOST (development only: production requires it) emails stay queued.
const outbox =
  config.mail === null
    ? null
    : createOutbox({
        db,
        channels: {
          EMAIL: createEmailChannel({
            transport: createSmtpTransport(config.mail),
            from: config.mail.from,
            redirectTo: config.mail.redirectTo,
          }),
        },
        compose: createComposer(db, {
          organisationName: config.organisationName,
          publicOrigin: config.publicOrigin,
        }),
        logger,
        // Emails failing for good (D92), but not an alert's own, which
        // would raise another.
        onFailed: async (failed) => {
          if (failed.kind === "ADMIN_ALERT") return;
          await adminAlerts.raise({
            kind: "EMAILS_FAILING",
            failedKind: failed.kind,
          });
        },
      });

// Every change to a visit, once committed, for the live updates (brief 5,
// B1).
const visitEvents = new VisitEvents(logger);
// GET /api/events: those changes, to each open page (B2).
const eventStreams = createEventStreams({ db, visitEvents, logger });

// The minute scheduler (brief 4): visits whose window or day has ended,
// the daily reminders, and kiosk iPads that have gone quiet.
const scheduler = createScheduler({
  logger,
  tasks: [
    autoSignOutTask(db, logger, visitEvents),
    reminderTask(db, logger, () => outbox?.wake()),
    deviceOfflineTask(db, config.adminEmails, logger, () => outbox?.wake()),
  ],
});

const server = createApp(config, {
  logger,
  api: apiRoutes({
    branding,
    theme,
    signOutUrl: config.signOutUrl,
    signOutCookies: config.signOutCookies,
    db,
    filesDir: config.filesDir,
    hrtSync,
    onNotificationsQueued: () => outbox?.wake(),
    visitEvents,
    eventStreams,
  }),
  kiosk: kioskRoutes({
    branding,
    theme,
    db,
    filesDir: config.filesDir,
    limiter: new RateLimiter(logger),
    pairingGuard: createPairingGuard({ logger }),
    visitEvents,
    onSignedIn: (outcome) => {
      if (outcome.repeated) return;
      outbox?.wake();
      // D92's alert: the log line, and the email within its limits.
      if (outcome.reachedNobody) {
        logger.warn("A visit reached nobody", {
          alert: "visit_reached_nobody",
          visitId: outcome.answer.visitId,
        });
        void adminAlerts.raise({
          kind: "VISIT_REACHED_NOBODY",
          visitId: outcome.answer.visitId,
        });
      }
    },
  }),
  links: linkRoutes({
    db,
    organisationName: config.organisationName,
    logger,
    actions: hostLinkActions({
      db,
      filesDir: config.filesDir,
      onNotificationsQueued: () => outbox?.wake(),
      visitEvents,
    }),
  }),
  isHealthy: () => databaseAnswers(db),
  onServerError: serverErrors.record,
}).listen(config.port, (error) => {
  if (error) {
    logger.error("Couldn't start the API", errorFields(error));
    process.exit(1);
  }
  logger.info("API listening", { port: config.port });
  hrtSync.startSchedule();
  scheduler.start();
  if (outbox === null) {
    logger.warn("Email is off: SMTP_HOST isn't set, so emails stay queued");
  } else {
    outbox.start().catch((error: unknown) => {
      logger.error("Couldn't start the outbox", errorFields(error));
    });
  }
  if (backups === null) {
    logger.info("Backups are off: BACKUP_DIR isn't set");
  } else {
    backups.startSchedule();
  }
});

// Docker stops the container with SIGTERM: finish the requests in flight,
// any running sync (which commits or rolls back), any running backup and
// the email being sent, close the database, then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    logger.info("Stopping", { signal });
    // Open streams would keep the server from closing; pages reconnect
    // once it's back.
    eventStreams.closeAll();
    const requestsDone = new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    Promise.all([
      requestsDone,
      hrtSync.stop(),
      backups?.stop(),
      outbox?.stop(),
      scheduler.stop(),
    ])
      .then(() => db.$disconnect())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          logger.error("Couldn't stop cleanly", errorFields(error));
          process.exit(1);
        },
      );
  });
}
