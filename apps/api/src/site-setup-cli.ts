// The site-setup command's entry point (see site-setup-command.ts). In the
// container:
//   docker compose exec -T api /nodejs/bin/node dist/site-setup-cli.js sites
// In development: pnpm --filter @nextreception/api site-setup sites
// It reads the API's settings, as the API does, and opens the same
// database; it doesn't migrate it (the API does, at start).
import { text } from "node:stream/consumers";
import { loadConfigOrExit, orExitOnConfigError } from "./config.js";
import { checkDatabaseFile, openDatabase } from "./db.js";
import { siteSetupCommand } from "./site-setup-command.js";

const config = loadConfigOrExit(process.env);
orExitOnConfigError(() => {
  checkDatabaseFile(config.databaseFile);
});
const db = await openDatabase(config.databaseFile);
try {
  process.exitCode = await siteSetupCommand(
    process.argv.slice(2),
    { db, adminEmails: config.adminEmails },
    {
      readStdin: () => text(process.stdin),
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    },
  );
} finally {
  await db.$disconnect();
}
