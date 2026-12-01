import { defineConfig } from "prisma/config";

// The Prisma CLI's settings: where the schema and migrations live, and the
// database to migrate. The CLI reads the same DATABASE_FILE as the API;
// commands that don't touch a database (generate) run without it.
const file = process.env.DATABASE_FILE;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  ...(file ? { datasource: { url: `file:${file}` } } : {}),
});
