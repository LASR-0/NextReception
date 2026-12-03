import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  STAND_IN_KEY,
  type StandInHrt,
  standInData,
  startStandInHrt,
} from "../test-support/stand-in-hrt.js";
import { type HrtFailure, HrtError, createHrtClient } from "./client.js";

let hrt: StandInHrt;
beforeAll(async () => {
  hrt = await startStandInHrt();
});
afterAll(async () => {
  await hrt.close();
});
beforeEach(() => {
  hrt.reset();
});

const client = (options: { apiKey?: string; timeoutMs?: number } = {}) =>
  createHrtClient({ baseUrl: hrt.url, apiKey: STAND_IN_KEY, ...options });

// The HrtError a snapshot fails with.
async function failure(apiKey = STAND_IN_KEY, timeoutMs?: number) {
  try {
    await client({ apiKey, timeoutMs }).fetchSnapshot();
  } catch (error) {
    if (error instanceof HrtError) return error;
    throw error;
  }
  throw new Error("expected fetchSnapshot to fail");
}

const paths = () => hrt.requests.map((r) => r.path);

describe("fetchSnapshot", () => {
  test("reads the four lists, users first, with the key as a Bearer token", async () => {
    const snapshot = await client().fetchSnapshot();
    expect(paths()).toEqual([
      "/api/users",
      "/api/locations",
      "/api/departments",
      "/api/employees?activeOnly=true",
    ]);
    expect(new Set(hrt.requests.map((r) => r.authorization))).toEqual(
      new Set([`Bearer ${STAND_IN_KEY}`]),
    );
    expect(snapshot.users).toHaveLength(2);
    expect(snapshot.locations.map((l) => l.id)).toEqual([-1, 1, 2]);
    expect(snapshot.departments[1]).toEqual({
      id: 11,
      name: "Workshop",
      isActive: true,
      parentDepartmentId: 10,
      level: 1,
    });
  });

  test("keeps only the fields the sync uses", async () => {
    const { employees, users } = await client().fetchSnapshot();
    expect(employees[0]).toEqual({
      id: 101,
      legalFirstName: "Alexandra",
      legalLastName: "Example",
      preferredFirstName: "Alex",
      preferredLastName: null,
      title: "Technician",
      finishDate: null,
      departmentId: 10,
      locationId: 1,
      mobile: "0400 000 000",
      isActive: true,
    });
    expect(Object.keys(users[0] ?? {}).sort()).toEqual([
      "email",
      "employeeId",
      "id",
      "managedDepartments",
    ]);
    expect(JSON.stringify(employees)).not.toMatch(/notes|usi|INVENTED|07 0000/);
  });

  test("turns a finish date into a Date", async () => {
    const data = standInData();
    const [first] = data["/api/employees?activeOnly=true"];
    hrt.answer("/api/employees?activeOnly=true", {
      body: [{ ...first, finishDate: "2026-11-30T14:00:00.000Z" }],
    });
    const { employees } = await client().fetchSnapshot();
    expect(employees[0]?.finishDate).toEqual(
      new Date("2026-11-30T14:00:00.000Z"),
    );
  });
});

describe("failures", () => {
  test.each<
    [string, string, Parameters<StandInHrt["answer"]>[1], HrtFailure, string]
  >([
    [
      "a refused key",
      "/api/users",
      { status: 401, body: {} },
      "refused_key",
      "HRT refused the API key. Check HRT_API_KEY.",
    ],
    [
      "the daily limit",
      "/api/users",
      { status: 429, body: {} },
      "rate_limited",
      "HRT's daily limit for this key is used up.",
    ],
    [
      "a forbidden list",
      "/api/employees?activeOnly=true",
      { status: 403, body: {} },
      "not_admin",
      "HRT_API_KEY must belong to an HRT admin",
    ],
    [
      "a server error",
      "/api/locations",
      { status: 500, body: { details: "secret stack" } },
      "http_error",
      "HRT answered /api/locations with status 500. HRT also answers 500 when this key's daily limit is used up, so check that first.",
    ],
    [
      "a bad gateway",
      "/api/locations",
      { status: 502, body: {} },
      "http_error",
      "HRT answered /api/locations with status 502.",
    ],
    [
      "a redirect to sign in",
      "/api/users",
      { status: 302, headers: { Location: "/auth" } },
      "redirected",
      "HRT_URL must be HRT's own address",
    ],
    [
      "an answer that isn't JSON",
      "/api/departments",
      { raw: "<html>Sign in</html>" },
      "unexpected_answer",
      "isn't JSON",
    ],
    [
      "a missing field",
      "/api/locations",
      { body: [{ id: 1, name: "Example North", isActive: true }] },
      "unexpected_answer",
      "(at 0.state)",
    ],
  ])("explains %s", async (_case, path, answer, reason, message) => {
    hrt.answer(path, answer);
    const error = await failure();
    expect(error.reason).toBe(reason);
    expect(error.path).toBe(path);
    expect(error.message).toContain(message);
  });

  test("names the daily limit only for a 500", async () => {
    hrt.answer("/api/locations", { status: 502, body: {} });
    const error = await failure();
    expect(error.message).not.toContain("daily limit");
  });

  test("uses the real HRT's 401 for a wrong key", async () => {
    const error = await failure("wrong_key_0123456789abcdef0123456789abcdef");
    expect(error.reason).toBe("refused_key");
    expect(error.message).not.toContain("wrong_key");
  });

  test("stops at the first failure, saving the key's allowance", async () => {
    hrt.answer("/api/locations", { status: 500, body: {} });
    await failure();
    expect(paths()).toEqual(["/api/users", "/api/locations"]);
  });

  test("never repeats what HRT sent back, even in a bad field", async () => {
    hrt.answer("/api/locations", {
      body: [{ id: 1, name: "Example North", state: 42, isActive: true }],
    });
    const error = await failure();
    expect(error.message).not.toContain("42");
    expect(error.message).not.toContain("Example North");
  });

  test("gives up on a slow HRT", async () => {
    hrt.answer("/api/users", { delayMs: 500, body: [] });
    const error = await failure(STAND_IN_KEY, 50);
    expect(error.reason).toBe("timed_out");
    expect(error.message).toBe(
      "HRT didn't answer /api/users within 0.05 seconds.",
    );
  });

  test("says when HRT can't be reached", async () => {
    // A port that was free a moment ago: nothing listens there now.
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    server.close();
    await once(server, "close");

    const error = await createHrtClient({
      baseUrl: `http://127.0.0.1:${String(port)}`,
      apiKey: STAND_IN_KEY,
    })
      .fetchSnapshot()
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      reason: "unreachable",
      message: "HRT couldn't be reached.",
    });
  });
});

describe("a key whose owner isn't an HRT admin", () => {
  test("is refused at the user list, before employees are asked for", async () => {
    // What HRT sends a non-admin: names and employee links, no emails.
    hrt.answer("/api/users", {
      body: [
        { id: "user-1", name: "Alex Example", employeeId: 101, employee: null },
      ],
    });
    const error = await failure();
    expect(error).toMatchObject({ reason: "not_admin", path: "/api/users" });
    expect(paths()).toEqual(["/api/users"]);
  });

  test("is refused when departments come without their managers", async () => {
    const departments = standInData()["/api/departments"].map((d) => {
      const copy: Record<string, unknown> = { ...d };
      delete copy.managers;
      return copy;
    });
    hrt.answer("/api/departments", { body: departments });
    const error = await failure();
    expect(error).toMatchObject({
      reason: "not_admin",
      path: "/api/departments",
    });
    expect(paths()).not.toContain("/api/employees?activeOnly=true");
  });
});

test("no error ever holds the key", async () => {
  const answers: [string, Parameters<StandInHrt["answer"]>[1]][] = [
    ["/api/users", { status: 401, body: {} }],
    ["/api/users", { status: 429, body: {} }],
    ["/api/users", { status: 302, headers: { Location: "/auth" } }],
    ["/api/locations", { status: 500, body: {} }],
    ["/api/departments", { raw: "nope" }],
  ];
  for (const [path, answer] of answers) {
    hrt.reset();
    hrt.answer(path, answer);
    const error = await failure();
    expect(`${error.message} ${error.stack ?? ""}`).not.toContain(STAND_IN_KEY);
  }
});
