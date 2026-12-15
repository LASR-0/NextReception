import type { Me } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aSite, previewOf } from "./test/sites.js";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";

// Kiosk setup's frame and home screen (brief 5, F1): the publish state,
// Publish and Discard, each confirmed; the home screen's settings, saved
// as they change; and the preview, from the setup's kiosk configuration.
// Invented organisation, site and wording.

const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const admin: Me = {
  email: "alex.example@example.org",
  name: "Alex Example",
  isAdmin: true,
  hasSiteRole: false,
  personId: null,
  siteId: north.id,
  sites: [north],
};
const site = aSite();

const refusal = (message: string, path: string, rule: string): FakeAnswer => ({
  status: 400,
  body: {
    error: {
      code: "bad_request",
      message,
      requestId: "req-1",
      details: [{ path, rule }],
    },
  },
});

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites/1": ok(site),
    "/api/sites/1/kiosk-config": ok(previewOf(site)),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const preview = (name: RegExp) => screen.findByRole("img", { name });
const previewsFetched = (asked: string[]) =>
  asked.filter((a) => a === "/api/sites/1/kiosk-config").length;

test("shows the publish state, the home screen's settings and its preview", async () => {
  signedInAs(admin);
  renderAt("/kiosk");

  expect(await screen.findByText("Published")).toBeDefined();
  await waitFor(() => {
    expect(window.location.search).toBe("?site=1");
  });
  expect(
    screen.getByText(
      "Published 14 Dec 2026, 9:05 am by alex.example@example.org. The iPads show what's here.",
    ),
  ).toBeDefined();
  expect(
    screen
      .getByRole("button", { name: "Publish to kiosk" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Welcome heading" })
      .value,
  ).toBe("Welcome to Example North");

  const home = await preview(/^The home screen, in the light theme$/);
  expect(within(home).getByText("Welcome to Example North")).toBeDefined();
  expect(within(home).getByText("Tap to sign in")).toBeDefined();
  expect(within(home).getByText("Leaving? Sign out")).toBeDefined();
  expect(within(home).getByText("Mon 14 Dec · 10:00 am")).toBeDefined();
  expect(home.getAttribute("data-color-mode")).toBe("light");
});

test("a text saves when you leave it, and the preview follows as you type", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({ welcomeText: "Hello there", hasUnpublishedChanges: true }),
    ),
  });
  renderAt("/kiosk?site=1");
  const user = userEvent.setup();
  const welcome = await screen.findByRole("textbox", {
    name: "Welcome heading",
  });
  await preview(/^The home screen/);

  await user.clear(welcome);
  await user.type(welcome, "Hello there");
  expect(
    within(await preview(/^The home screen/)).getByText("Hello there"),
  ).toBeDefined();
  expect(asked.some((a) => a.startsWith("PATCH"))).toBe(false);

  const before = previewsFetched(asked);
  await user.tab();
  expect(asked).toContain('PATCH /api/sites/1 {"welcomeText":"Hello there"}');
  expect(await screen.findByText("Unpublished changes")).toBeDefined();
  await waitFor(() => {
    expect(previewsFetched(asked)).toBe(before + 1);
  });
  expect(
    screen
      .getByRole("button", { name: "Publish to kiosk" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("a choice the API refuses goes back, saying why against it", async () => {
  signedInAs(admin, {
    "PATCH /api/sites/1": refusal(
      "Visitors need a way to sign out. Add a Sign out button before hiding the one on the home screen.",
      "showSignOutButton",
      "needs_a_way_to_sign_out",
    ),
  });
  renderAt("/kiosk?site=1");
  const user = userEvent.setup();
  const signOut = await screen.findByRole("checkbox", {
    name: 'Show the "Leaving? Sign out" button on the home screen',
  });

  await user.click(signOut);
  expect(
    await screen.findByText(
      "Visitors need a way to sign out. Add a Sign out button before hiding the one on the home screen.",
    ),
  ).toBeDefined();
  expect((signOut as HTMLInputElement).checked).toBe(true);
});

test("the theme and the walk-up show in the preview", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/sites/1": ok(
      aSite({ themeMode: "DARK", hasUnpublishedChanges: true }),
    ),
  });
  renderAt("/kiosk?site=1");
  const user = userEvent.setup();
  await preview(/^The home screen, in the light theme$/);

  await user.click(screen.getByRole("radio", { name: "Dark" }));
  expect(asked).toContain('PATCH /api/sites/1 {"themeMode":"DARK"}');
  const dark = await preview(/^The home screen, in the dark theme$/);
  expect(dark.getAttribute("data-color-mode")).toBe("dark");

  await user.click(screen.getByRole("button", { name: "Someone walks up" }));
  const walkUp = await preview(/as someone walks up/);
  expect(
    within(walkUp).getByText(
      "The camera only wakes the screen. Nothing is saved until you take your photo.",
    ),
  ).toBeDefined();
});

test("with wake off, someone walking up sees the home screen", async () => {
  signedInAs(admin, {
    "/api/sites/1/kiosk-config": ok(previewOf(aSite({ wakeEnabled: false }))),
    "/api/sites/1": ok(aSite({ wakeEnabled: false })),
  });
  renderAt("/kiosk?site=1");
  const user = userEvent.setup();
  await preview(/^The home screen/);

  await user.click(screen.getByRole("button", { name: "Someone walks up" }));
  expect(
    screen.getByText(
      "Wake is off, so the screen stays on the home screen until someone taps it.",
    ),
  ).toBeDefined();
  expect(screen.queryByRole("img", { name: /as someone walks up/ })).toBeNull();
});

test("publishes once confirmed", async () => {
  const asked = signedInAs(admin, {
    "/api/sites/1": ok(aSite({ hasUnpublishedChanges: true })),
    "POST /api/sites/1/publish": ok(
      aSite({ publishedAt: "2026-12-14T00:00:00Z" }),
    ),
  });
  renderAt("/kiosk?site=1");
  const user = userEvent.setup();

  await user.click(
    await screen.findByRole("button", { name: "Publish to kiosk" }),
  );
  const confirming = await screen.findByRole("dialog", {
    name: "Publish to the iPads at Example North?",
  });
  expect(asked).not.toContain("POST /api/sites/1/publish");
  await user.click(within(confirming).getByRole("button", { name: "Publish" }));

  expect(asked).toContain("POST /api/sites/1/publish");
  expect(
    await screen.findByText(
      "Published 14 Dec 2026, 10:00 am by alex.example@example.org. The iPads show what's here.",
    ),
  ).toBeDefined();
  // The header's sites are fetched again: a time zone published changes
  // the one they give.
  const published = asked.indexOf("POST /api/sites/1/publish");
  await waitFor(() => {
    expect(asked.slice(published)).toContain("/api/me");
  });
});

test("discards once confirmed, and the settings go back to what's published", async () => {
  const asked = signedInAs(admin, {
    "/api/sites/1": ok(
      aSite({ welcomeText: "Not yet live", hasUnpublishedChanges: true }),
    ),
    "/api/sites/1/kiosk-config": ok(
      previewOf(aSite({ welcomeText: "Not yet live" })),
    ),
    "POST /api/sites/1/discard": ok(site),
  });
  renderAt("/kiosk?site=1");
  const user = userEvent.setup();
  const welcome = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Welcome heading" });
  await screen.findByText("Unpublished changes");
  expect(welcome().value).toBe("Not yet live");

  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  const confirming = await screen.findByRole("dialog", {
    name: "Discard the unpublished changes?",
  });
  expect(
    within(confirming).getByText(
      "The home screen, buttons and site settings go back to what was published 14 Dec 2026, 9:05 am. Every change since is lost.",
    ),
  ).toBeDefined();
  await user.click(
    within(confirming).getByRole("button", { name: "Discard changes" }),
  );

  expect(asked).toContain("POST /api/sites/1/discard");
  await waitFor(() => {
    expect(welcome().value).toBe("Welcome to Example North");
  });
});

test("a site never published can't be discarded, and says so", async () => {
  signedInAs(admin, {
    "/api/sites/1": ok(
      aSite({
        publishedAt: null,
        publishedBy: null,
        hasUnpublishedChanges: true,
      }),
    ),
  });
  renderAt("/kiosk?site=1");

  expect(
    await screen.findByText(
      "The iPads here can't be used until this site is published.",
    ),
  ).toBeDefined();
  expect(
    screen
      .getByRole("button", { name: "Discard changes" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Publish to kiosk" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("is for admins only", async () => {
  const asked = signedInAs({ ...admin, isAdmin: false });
  renderAt("/kiosk");

  expect(await screen.findByText("You can't use this page")).toBeDefined();
  expect(asked).not.toContain("/api/sites/1");
});
