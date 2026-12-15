import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ErrorResponse, PersonEmail } from "@nextreception/contract";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import type { Config } from "../config.js";
import type { Database } from "../db.js";
import { createLogger } from "../logger.js";
import { loadRoutingDirectory } from "../routing.js";
import { seedSettings } from "../settings.js";
import {
  type TestDatabase,
  migratedDatabase,
} from "../test-support/database.js";
import { apiRoutes } from "./index.js";

// Email overrides through the API (brief 4, G3), for admins. Every person,
// place and address is invented.

const config: Config = {
  port: 0,
  bodyLimitBytes: 1024,
  logLevel: "error",
  databaseFile: "/unused.db",
  authEmailHeader: "x-user-email",
  authNameHeader: null,
  adminEmails: new Set(["admin@example.org"]),
  wardenEmails: new Set(),
  superUserEmails: new Set(),
  publicOrigin: "https://reception.example.org",
  proxySecret: "0123456789abcdef0123456789abcdef",
  organisationName: "Example Org",
  organisationLogoFile: null,
  organisationThemeFile: null,
  signOutUrl: null,
  signOutCookies: null,
  dashboardDir: null,
  filesDir: "/unused-files",
  hrtUrl: "unused",
  hrtApiKey: "unused",
  backup: null,
  mail: null,
};
const logger = createLogger({ level: "error", write: () => undefined });
const noSync = {
  runNow: () => false,
  status: () =>
    Promise.resolve({
      running: false,
      runningSince: null,
      lastSucceededAt: null,
      lastRun: null,
    }),
};
// 10:00 am on 11 December in Brisbane.
const NOW = new Date("2026-12-11T00:00:00Z");

let testDb: TestDatabase;
let db: Database;
let server: Server;
let base: string;
const people: Record<string, number> = {};
const person = (first: string) => people[first] ?? 0;

beforeAll(async () => {
  testDb = await migratedDatabase();
  db = testDb.db;
  await seedSettings(db, { EMAIL_DOMAIN: "example.org" }, logger);
  const syncedAt = new Date("2026-12-01T00:00:00Z");
  const location = await db.location.create({
    data: {
      hrtId: 1,
      name: "Example North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
      syncedAt,
    },
  });
  const department = await db.department.create({
    data: { hrtId: 10, name: "Workshop", level: 1, isActive: true, syncedAt },
  });
  let hrtId = 100;
  for (const first of ["Sam", "Bea", "Kim", "Old"]) {
    hrtId += 1;
    people[first] = (
      await db.person.create({
        data: {
          hrtId,
          firstName: first,
          lastName: "Example",
          legalFirstName: first,
          legalLastName: "Example",
          title: "Staff",
          departmentId: department.id,
          locationId: location.id,
          isActive: first !== "Old",
          derivedEmail: `${first.toLowerCase()}@example.org`,
          emailOverride: first === "Kim" ? "kim.longer@example.org" : null,
          syncedAt,
        },
      })
    ).id;
  }
  const api = apiRoutes({
    filesDir: config.filesDir,
    branding: { name: "Example Org", logo: null },
    db,
    hrtSync: noSync,
    now: () => NOW,
  });
  server = createApp(config, { logger, api }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

const request = (method: string, id: number, email: string, body?: unknown) =>
  fetch(`${base}/api/people/${String(id)}/email`, {
    method,
    headers: {
      "X-Proxy-Secret": config.proxySecret,
      "X-User-Email": email,
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const asAdmin = (method: string, id: number, body?: unknown) =>
  request(method, id, "admin@example.org", body);

async function email(response: Response): Promise<PersonEmail> {
  expect(response.status).toBe(200);
  return PersonEmail.parse(await response.json());
}

describe("email overrides", () => {
  test("give the derived address, the override and the one used", async () => {
    expect(await email(await asAdmin("GET", person("Kim")))).toEqual({
      personId: person("Kim"),
      derivedEmail: "kim@example.org",
      emailOverride: "kim.longer@example.org",
      email: "kim.longer@example.org",
    });
  });

  test("an admin sets one, and routing uses it", async () => {
    const set = await email(
      await asAdmin("PUT", person("Sam"), {
        emailOverride: "Sam.Longer@Example.org",
      }),
    );
    expect(set).toMatchObject({
      emailOverride: "sam.longer@example.org",
      email: "sam.longer@example.org",
    });
    const directory = await loadRoutingDirectory(db, NOW);
    expect(directory.people.get(person("Sam"))?.email).toBe(
      "sam.longer@example.org",
    );
    const audit = await db.auditEvent.findFirstOrThrow({
      where: {
        action: "person.email_override_set",
        entityId: String(person("Sam")),
      },
    });
    expect(audit.actor).toBe("admin@example.org");
    expect(audit.details).toEqual({ emailOverride: "sam.longer@example.org" });
  });

  test("the derived address itself clears it", async () => {
    const cleared = await email(
      await asAdmin("PUT", person("Sam"), { emailOverride: "sam@example.org" }),
    );
    expect(cleared.emailOverride).toBeNull();
    expect(
      await db.auditEvent.count({
        where: {
          action: "person.email_override_cleared",
          entityId: String(person("Sam")),
        },
      }),
    ).toBe(1);
  });

  test("refuses another active person's address, and anything not an address", async () => {
    for (const taken of ["bea@example.org", "KIM.LONGER@example.org"]) {
      const response = await asAdmin("PUT", person("Sam"), {
        emailOverride: taken,
      });
      expect(response.status).toBe(409);
      expect(
        ErrorResponse.parse(await response.json()).error.details?.[0],
      ).toEqual({ path: "emailOverride", rule: "email_in_use" });
    }
    // Someone inactive's is free.
    expect(
      (
        await email(
          await asAdmin("PUT", person("Sam"), {
            emailOverride: "old@example.org",
          }),
        )
      ).email,
    ).toBe("old@example.org");
    expect(
      (await asAdmin("PUT", person("Sam"), { emailOverride: "not one" }))
        .status,
    ).toBe(400);
  });

  test("an admin clears one, once", async () => {
    expect(
      (await email(await asAdmin("DELETE", person("Sam")))).emailOverride,
    ).toBeNull();
    await asAdmin("DELETE", person("Sam"));
    expect(
      await db.auditEvent.count({
        where: {
          action: "person.email_override_cleared",
          entityId: String(person("Sam")),
        },
      }),
    ).toBe(2);
  });

  test("is for admins only, and for active people", async () => {
    expect(
      (await request("GET", person("Sam"), "sam@example.org")).status,
    ).toBe(403);
    expect(
      (
        await request("PUT", person("Sam"), "sam@example.org", {
          emailOverride: "sam.x@example.org",
        })
      ).status,
    ).toBe(403);
    expect((await asAdmin("GET", person("Old"))).status).toBe(404);
    expect((await asAdmin("GET", 99999)).status).toBe(404);
  });
});
