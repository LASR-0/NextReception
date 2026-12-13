import { afterEach, describe, expect, test, vi } from "vitest";
import {
  fetchHrtSync,
  fetchMe,
  fetchOrganisation,
  startHrtSync,
} from "./api.js";

// fetch answering with this response, recording how it was called.
function serverAnswers(response: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchMe", () => {
  test("returns who is signed in", async () => {
    const me = {
      email: "sam@example.org",
      name: "Sam Example",
      isAdmin: true,
      hasSiteRole: false,
      personId: 7,
      siteId: 1,
      sites: [
        { id: 1, displayName: "Example North", timezone: "Australia/Brisbane" },
      ],
    };
    serverAnswers(json(me));
    expect(await fetchMe()).toEqual({ state: "ok", data: me });
  });

  test("asks without following redirects", async () => {
    const fetchMock = serverAnswers(
      json({ email: "sam@example.org", name: null, isAdmin: false }),
    );
    await fetchMe();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/me",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  test("treats a redirect to the login page as signed out", async () => {
    // What a browser hands back for a redirect it wasn't allowed to follow.
    const redirected = new Response(null, { status: 200 });
    Object.defineProperty(redirected, "type", { value: "opaqueredirect" });
    serverAnswers(redirected);
    expect(await fetchMe()).toEqual({ state: "signed-out" });
  });

  test("treats a 401 as signed out", async () => {
    serverAnswers(json({ error: {} }, 401));
    expect(await fetchMe()).toEqual({ state: "signed-out" });
  });

  test.each([
    ["a server error", () => json({ error: {} }, 500)],
    ["a body that isn't JSON", () => new Response("<html>")],
    ["a body that doesn't match the contract", () => json({ email: "x" })],
  ])("reports %s as unavailable", async (_case, response) => {
    serverAnswers(response());
    expect(await fetchMe()).toEqual({ state: "unavailable" });
  });

  test("reports a network failure as unavailable", async () => {
    serverAnswers(new TypeError("Failed to fetch"));
    expect(await fetchMe()).toEqual({ state: "unavailable" });
  });

  test("lets an abort through, for the caller to ignore", async () => {
    const controller = new AbortController();
    controller.abort();
    serverAnswers(new DOMException("Aborted", "AbortError"));
    await expect(fetchMe(controller.signal)).rejects.toThrow("Aborted");
  });
});

describe("fetchOrganisation", () => {
  test("returns the name and logo URL", async () => {
    const organisation = {
      name: "Example Org",
      logoUrl: "/api/organisation/logo?v=abc123",
    };
    const fetchMock = serverAnswers(json(organisation));
    expect(await fetchOrganisation()).toEqual({
      state: "ok",
      data: organisation,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/organisation",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  test("reports a logo on another server as unavailable", async () => {
    serverAnswers(
      json({ name: "Example Org", logoUrl: "https://elsewhere.example/x.png" }),
    );
    expect(await fetchOrganisation()).toEqual({ state: "unavailable" });
  });
});

const status = {
  running: true,
  runningSince: "2026-12-01T06:00:00.000Z",
  lastSucceededAt: null,
  lastRun: null,
};

describe("fetchHrtSync", () => {
  test("returns the sync's status", async () => {
    serverAnswers(json(status));
    expect(await fetchHrtSync()).toEqual({ state: "ok", data: status });
  });
});

describe("startHrtSync", () => {
  test("posts without following redirects, and returns the status", async () => {
    const fetchMock = serverAnswers(json(status, 202));
    expect(await startHrtSync()).toEqual({ state: "ok", data: status });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/hrt-sync",
      expect.objectContaining({ method: "POST", redirect: "manual" }),
    );
  });

  test("says when a sync is already running", async () => {
    serverAnswers(json({ error: { code: "conflict" } }, 409));
    expect(await startHrtSync()).toEqual({ state: "already-running" });
  });

  test("passes on the API's reason for refusing", async () => {
    serverAnswers(
      json(
        {
          error: {
            code: "forbidden",
            message: "Only admins can do that.",
            requestId: "r-1",
          },
        },
        403,
      ),
    );
    expect(await startHrtSync()).toEqual({
      state: "refused",
      message: "Only admins can do that.",
    });
  });

  test("treats a 401 as signed out, and a network failure as unavailable", async () => {
    serverAnswers(json({}, 401));
    expect(await startHrtSync()).toEqual({ state: "signed-out" });
    serverAnswers(new TypeError("Failed to fetch"));
    expect(await startHrtSync()).toEqual({ state: "unavailable" });
  });
});
