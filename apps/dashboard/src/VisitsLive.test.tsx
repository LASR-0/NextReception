import type { Me, VisitDetail, VisitList } from "@nextreception/contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POLL_MS, RETRY_MS, SILENT_MS } from "./live-visits.js";
import { FakeEventSource } from "./test/event-source.js";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";
import { aVisit, aVisitDetail } from "./test/visits.js";

// The Visits page follows the live updates (brief 5, C3). Invented
// organisation, people, sites and visitors.

const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const south = {
  id: 2,
  displayName: "Example South",
  timezone: "Australia/Sydney",
};
const staff: Me = {
  email: "sam.example@example.org",
  name: "Sam Example",
  isAdmin: false,
  hasSiteRole: false,
  personId: 7,
  siteId: north.id,
  sites: [north, south],
};

// 10 am on Monday 14 December 2026 in Brisbane. The clock runs, so the
// page's own waits do, and a test moves it on for the longer ones.
beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
    shouldAdvanceTime: true,
  });
  vi.setSystemTime(new Date("2026-12-14T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const LIST = "/api/visits?siteId=1&date=2026-12-14";
const first = aVisit({ id: 1, visitorName: "Alex Sample" });
const second = aVisit({ id: 2, visitorName: "Riley Example" });
const listOf = (visits = [first]): VisitList => ({
  site: north,
  date: "2026-12-14",
  visits,
});

// The fake API's answers, which a test changes as the API's data would.
function signedIn(more: Record<string, FakeAnswer> = {}) {
  const answers: Record<string, FakeAnswer> = {
    "/api/me": ok(staff),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    [LIST]: ok(listOf()),
    ...more,
  };
  const asked = fakeApi(answers);
  const listed = () => asked.filter((path) => path === LIST).length;
  return { answers, asked, listed };
}

const stream = () => {
  const open = FakeEventSource.open();
  expect(open).toHaveLength(1);
  const [only] = open;
  if (only === undefined) throw new Error("No stream is open");
  return only;
};
const visitorsShown = () =>
  within(screen.getByRole("table"))
    .getAllByRole("link")
    .map((link) => link.textContent);
const later = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function openVisits(address = "/visits") {
  renderAt(address);
  await screen.findByRole("table");
  await waitFor(() => {
    expect(FakeEventSource.open()).toHaveLength(1);
  });
  act(() => {
    stream().send("ready");
  });
}

test("opens one stream of live updates", async () => {
  signedIn();
  await openVisits();
  expect(stream().url).toBe("/api/events");
});

test("a sign-in at the site shown appears without a reload", async () => {
  const { answers, listed } = signedIn();
  await openVisits();
  expect(visitorsShown()).toEqual(["Alex Sample"]);

  answers[LIST] = ok(listOf([second, first]));
  act(() => {
    stream().send("visit", { visitId: 2, siteId: 1, change: "SIGNED_IN" });
  });

  await waitFor(() => {
    expect(visitorsShown()).toEqual(["Riley Example", "Alex Sample"]);
  });
  expect(listed()).toBe(2);
});

test("a change at another site doesn't list the day again", async () => {
  const { listed } = signedIn();
  await openVisits();

  act(() => {
    stream().send("visit", { visitId: 9, siteId: 2, change: "CLAIMED" });
    stream().send("heartbeat");
  });
  await later(1_000);
  expect(listed()).toBe(1);
});

test("a change to the visit open in the panel shows in it", async () => {
  const visit: VisitDetail = aVisitDetail({
    ...first,
    visitorName: "Alex Sample",
  });
  const { answers } = signedIn({ "/api/visits/1": ok(visit) });
  await openVisits("/visits/1?site=1");
  const panel = await screen.findByRole("dialog", { name: "Alex Sample" });
  expect(within(panel).getByText("Waiting for a host")).toBeDefined();

  answers["/api/visits/1"] = ok({
    ...visit,
    claimedByName: "Dana Example",
    claimedAt: "2026-12-14T00:00:00Z",
  });
  act(() => {
    stream().send("visit", { visitId: 1, siteId: 1, change: "CLAIMED" });
  });

  expect(await within(panel).findByText("On site")).toBeDefined();
  expect(within(panel).getByText("By Dana Example, 10:00 am")).toBeDefined();
});

test("with the stream down it says so and lists every 30 seconds, then catches up when it's back", async () => {
  const { answers, asked, listed } = signedIn();
  await openVisits();

  act(() => {
    stream().fail();
  });
  expect(await screen.findByText("Live updates have stopped")).toBeDefined();
  // A failed stream may be an ended sign-in, so it asks.
  await waitFor(() => {
    expect(asked.filter((path) => path === "/api/me")).toHaveLength(2);
  });
  expect(FakeEventSource.open()).toHaveLength(0);

  // Opened again after a second, and failing again.
  await later(RETRY_MS[0]);
  act(() => {
    stream().fail();
  });
  await later(POLL_MS);
  await waitFor(() => {
    expect(listed()).toBe(2);
  });
  expect(screen.getByText("Live updates have stopped")).toBeDefined();

  // Back: what changed meanwhile is fetched.
  answers[LIST] = ok(listOf([second, first]));
  await later(RETRY_MS[1]);
  act(() => {
    stream().send("ready");
  });
  await waitFor(() => {
    expect(visitorsShown()).toEqual(["Riley Example", "Alex Sample"]);
  });
  expect(screen.queryByText("Live updates have stopped")).toBeNull();
  // No more polling.
  const count = listed();
  await later(POLL_MS);
  expect(listed()).toBe(count);
});

test("a stream gone quiet is taken as down", async () => {
  signedIn();
  await openVisits();

  await later(SILENT_MS - 1_000);
  act(() => {
    stream().send("heartbeat");
  });
  await later(SILENT_MS - 1_000);
  expect(screen.queryByText("Live updates have stopped")).toBeNull();

  await later(2_000);
  expect(await screen.findByText("Live updates have stopped")).toBeDefined();
});

test("a stream that fails because the sign-in has ended says so, and stops", async () => {
  const { answers } = signedIn();
  await openVisits();

  answers["/api/me"] = { status: 401 };
  act(() => {
    stream().fail();
  });
  expect(await screen.findByText("You're signed out")).toBeDefined();
  await later(Math.max(...RETRY_MS));
  expect(FakeEventSource.open()).toHaveLength(0);
});

test("the list stays when a poll can't reach the server", async () => {
  const { answers } = signedIn();
  await openVisits();

  answers[LIST] = { status: 502 };
  act(() => {
    stream().fail();
  });
  await later(POLL_MS);
  expect(visitorsShown()).toEqual(["Alex Sample"]);
  expect(screen.queryByText("We couldn't reach the server")).toBeNull();
});

test("a message it doesn't understand is passed over", async () => {
  const { listed } = signedIn();
  await openVisits();

  act(() => {
    stream().send("visit", { visitId: "x" });
    stream().dispatchEvent(new MessageEvent("visit", { data: "not json" }));
  });
  await later(1_000);
  expect(listed()).toBe(1);
  expect(screen.queryByText("Live updates have stopped")).toBeNull();
});

test("leaving the page closes its stream", async () => {
  signedIn();
  const { router } = renderAt("/visits");
  await screen.findByRole("table");
  await waitFor(() => {
    expect(FakeEventSource.open()).toHaveLength(1);
  });

  await act(async () => {
    await router.navigate("/you");
  });
  expect(FakeEventSource.open()).toHaveLength(0);
});
