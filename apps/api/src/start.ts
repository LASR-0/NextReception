// The container's entry point (the image's CMD): check the settings, bring
// the database up to date with the committed migrations (decision D35),
// then start the API. Development runs main.ts directly and migrates with
// `pnpm --filter @nextreception/api db:migrate`.
import { loadConfigOrExit, orExitOnConfigError } from "./config.js";
import { checkDatabaseFile } from "./db.js";
import { createLogger } from "./logger.js";
import { migrateDatabase } from "./migrate.js";

// A missing setting or an unwritable data folder is reported as main.ts
// would, before the Prisma CLI can fail on it less clearly.
const config = loadConfigOrExit(process.env);
orExitOnConfigError(() => {
  checkDatabaseFile(config.databaseFile);
});
const logger = createLogger({ level: config.logLevel });

// A stop asked for while migrating waits for the migration to finish:
// killing the CLI part-way could leave a migration marked as failed, which
// someone would have to resolve by hand. Docker allows stop_grace_period
// (compose.yaml) before it kills the container anyway.
const stop: { signal: NodeJS.Signals | null } = { signal: null };
const holdStop = (signal: NodeJS.Signals) => {
  stop.signal = signal;
};
process.on("SIGTERM", holdStop);
process.on("SIGINT", holdStop);

const started = performance.now();
const result = await migrateDatabase(config.databaseFile);
const durationMs = Math.round(performance.now() - started);

process.off("SIGTERM", holdStop);
process.off("SIGINT", holdStop);
if (!result.ok) {
  // Docker restarts the container, which tries again; the migration left
  // the database as it was, or marked as failed for someone to resolve.
  logger.error("Couldn't migrate the database", {
    alert: "migration_failed",
    exitCode: result.exitCode,
    reason: result.reason,
    durationMs,
  });
  process.exit(1);
}
if (result.applied.length === 0) {
  logger.info("Database up to date", { durationMs });
} else {
  logger.info("Database migrated", {
    count: result.applied.length,
    migrations: result.applied.join(", "),
    durationMs,
  });
}

if (stop.signal !== null) {
  logger.info("Stopping before the API started", { signal: stop.signal });
  process.exit(0);
}

await import("./main.js");
