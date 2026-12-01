// The API's entry point: check the settings, then serve.
import { createApp } from "./app.js";
import { loadConfigOrExit } from "./config.js";

const config = loadConfigOrExit(process.env);

const server = createApp(config).listen(config.port, (error) => {
  if (error) {
    process.stderr.write(`Couldn't start the API: ${error.message}\n`);
    process.exit(1);
  }
  // Replaced by the structured logger in the next commit.
  process.stdout.write(`API listening on port ${String(config.port)}\n`);
});

// Docker stops the container with SIGTERM: finish the requests in flight,
// then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}
