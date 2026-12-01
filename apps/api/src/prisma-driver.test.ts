import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { afterAll, expect, test } from "vitest";
import { PrismaClient } from "./generated/prisma/client.js";

// Proves the database stack runs here: Prisma 7's generated client, its
// better-sqlite3 adapter, and better-sqlite3 13.2.0, which the workspace
// forces in place of the 12.x the adapter asks for (decision D27). The
// connection settings and the schema come in later commits.

const dir = mkdtempSync(join(tmpdir(), "nextreception-prisma-"));
const prisma = new PrismaClient({
  adapter: new PrismaBetterSqlite3({ url: join(dir, "probe.db") }),
});

afterAll(async () => {
  await prisma.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

test("runs a query through the adapter", async () => {
  const [row] = await prisma.$queryRaw<
    { version: string }[]
  >`SELECT sqlite_version() AS version`;
  expect(row?.version).toMatch(/^3\.\d+\.\d+$/);
});

test("writes and reads back inside a transaction", async () => {
  await prisma.$transaction([
    prisma.$executeRaw`CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`,
    prisma.$executeRaw`INSERT INTO probe (name) VALUES (${"Example"})`,
  ]);
  expect(await prisma.$queryRaw`SELECT id, name FROM probe`).toEqual([
    { id: 1, name: "Example" },
  ]);
});

test("rolls a failed transaction back", async () => {
  await expect(
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO probe (name) VALUES (${"Kept out"})`;
      throw new Error("stop");
    }),
  ).rejects.toThrow("stop");
  expect(
    await prisma.$queryRaw`SELECT COUNT(*) AS count FROM probe WHERE name = ${"Kept out"}`,
    // Raw COUNT(*) comes back as a BigInt.
  ).toEqual([{ count: 0n }]);
});
