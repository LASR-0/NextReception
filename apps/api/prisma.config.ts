import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "prisma/config";

// The Prisma CLI's settings: where the schema and migrations live, and the
// database to migrate. The CLI reads the same DATABASE_FILE as the API;
// commands that don't touch a database (generate) run without it.
//
// In development the settings live in apps/api/.env, as for `pnpm dev`. A
// variable already set in the environment wins over the file. Containers
// have no .env file; their settings come from the compose file.
const envFile = fileURLToPath(new URL(".env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const file = process.env.DATABASE_FILE;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  ...(file ? { datasource: { url: `file:${file}` } } : {}),
});
