// The sample-email command's entry point (see sample-email.ts). In the
// container:
//   docker compose exec api /nodejs/bin/node dist/sample-email-cli.js --to you@example.org
// In development: pnpm --filter @nextreception/api sample-email --to you@example.org
// It reads the API's settings, as the API does, and opens no database.
import { loadConfigOrExit } from "./config.js";
import { createEmailChannel, createSmtpTransport } from "./email.js";
import { sampleEmailCommand } from "./sample-email.js";

const config = loadConfigOrExit(process.env);
const transport =
  config.mail === null ? null : createSmtpTransport(config.mail);
try {
  process.exitCode = await sampleEmailCommand(
    process.argv.slice(2),
    {
      channel:
        config.mail === null || transport === null
          ? null
          : createEmailChannel({
              transport,
              from: config.mail.from,
              redirectTo: config.mail.redirectTo,
            }),
      branding: {
        organisationName: config.organisationName,
        publicOrigin: config.publicOrigin,
      },
    },
    {
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    },
  );
} finally {
  transport?.close();
}
