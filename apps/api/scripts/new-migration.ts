// Writes a new migration: the SQL that brings the committed migrations up to
// schema.prisma, into prisma/migrations/<UTC time>_<name>/migration.sql.
//
//   pnpm --filter @nextreception/api db:new-migration add_visits
//
// It never opens a database, so unlike `prisma migrate dev` it can't offer
// to reset yours. Apply it afterwards with `db:migrate`.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = fileURLToPath(new URL("../", import.meta.url));
const say = (text: string) => process.stdout.write(`${text}\n`);
const fail = (text: string): never => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

const name = process.argv[2] ?? "";
if (!/^[a-z][a-z0-9_]{0,49}$/.test(name)) {
  fail(
    "Give the migration a name: lowercase letters, digits and underscores, e.g. add_visits.",
  );
}

// migrate diff needs a DATABASE_FILE, though it never opens it: without
// one, Prisma 7 prints nothing and reports no difference.
const scratch = mkdtempSync(join(tmpdir(), "nextreception-migration-"));
const result = spawnSync(
  join(apiDir, "node_modules", ".bin", "prisma"),
  [
    "migrate",
    "diff",
    "--from-migrations",
    "prisma/migrations",
    "--to-schema",
    "prisma/schema.prisma",
    "--script",
    "--exit-code",
  ],
  {
    cwd: apiDir,
    env: {
      ...process.env,
      DATABASE_FILE: join(scratch, "never-created.db"),
      CHECKPOINT_DISABLE: "1",
    },
    encoding: "utf8",
  },
);
rmSync(scratch, { recursive: true, force: true });

if (result.status === 0) {
  say("Nothing to migrate: the migrations already match schema.prisma.");
  process.exit(0);
}
if (result.status !== 2) {
  fail(`prisma migrate diff failed:\n${result.stderr}`);
}

// Prisma's own folder name: the UTC time to the second, then the name.
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const folder = join(apiDir, "prisma", "migrations", `${stamp}_${name}`);
mkdirSync(folder);
writeFileSync(join(folder, "migration.sql"), result.stdout.trimStart());
say(`Wrote prisma/migrations/${stamp}_${name}/migration.sql. Read it, then`);
say("apply it with `pnpm --filter @nextreception/api db:migrate`.");
