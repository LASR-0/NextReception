import {
  type Me,
  type VisitDetail,
  type VisitList,
  VisitSummary,
} from "@nextreception/contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type FakeAnswer,
  chosenIn,
  choose,
  fakeApi,
  menuButton,
  ok,
  optionsIn,
  renderAt,
} from "./test/render.js";
import { aVisitDetail } from "./test/visits.js";

// A visit's details and actions (brief 5, C2). Invented organisation,
// people, sites and visitors.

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

// 10 am on Monday 14 December 2026 in Brisbane.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const visit = aVisitDetail({
  id: 5,
  visitorName: "Alex Sample",
  visitorCompany: "Example Pty Ltd",
  hostName: "Hal Example",
  // 9:05 am.
  signedInAt: "2026-12-13T23:05:00Z",
  // 5 pm.
  expectedOutAt: "2026-12-14T07:00:00Z",
  hasPhoto: true,
  answers: [
    {
      position: 0,
      fieldType: "FULL_NAME",
      title: "Your name",
      value: "Alex Sample",
    },
    {
      position: 1,
      fieldType: "TEXT",
      title: "Car registration",
      value: "<b>ABC</b> 123",
    },
  ],
  told: [
    { name: "Hal Example", routeNote: null, email: "SENT" },
    {
      name: "Dana Example",
      routeNote: "Hal Example away, so their backup",
      email: "SENDING",
    },
    { name: "desk@example.org", routeNote: null, email: "FAILED" },
  ],
});
// The list's view of a visit: its details' schema without the details.
const summary = (detail: VisitDetail) => VisitSummary.parse(detail);

const listOf = (visits: VisitDetail[]): VisitList => ({
  site: north,
  date: "2026-12-14",
  visits: visits.map(summary),
});

function signedInAs(me: Me, answers: Record<string, FakeAnswer>) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/visits?siteId=1&date=2026-12-14": ok(listOf([visit])),
    "/api/visits/5": ok(visit),
    ...answers,
  });
}

const panel = () => screen.findByRole("dialog", { name: "Alex Sample" });
// A fact by its name, in the panel.
const fact = (within_: HTMLElement, term: string) =>
  within(within_).getByText(term, { selector: "dt" }).nextElementSibling
    ?.textContent;

test("a visitor in the list opens their details at the visit's own address", async () => {
  signedInAs(staff, {});
  renderAt("/visits");
  const user = userEvent.setup();

  const link = await screen.findByRole("link", { name: "Alex Sample" });
  await waitFor(() => {
    expect(link.getAttribute("href")).toBe("/visits/5?site=1");
  });
  await user.click(link);

  const shown = await panel();
  expect(window.location.pathname).toBe("/visits/5");
  expect(window.location.search).toBe("?site=1");
  expect(within(shown).getByText("Example Pty Ltd")).toBeDefined();
  expect(within(shown).getByText("Waiting for a host")).toBeDefined();
  expect(
    within(shown)
      .getByRole("img", { name: "Photo of Alex Sample" })
      .getAttribute("src"),
  ).toBe("/api/visits/5/photo");
  expect(fact(shown, "Here for")).toBe("Hal Example");
  expect(fact(shown, "Signed in")).toBe("9:05 am, at Front desk");
  expect(fact(shown, "Leaving by")).toBe("5:00 pm");
  // What they typed, as text.
  expect(fact(shown, "Car registration")).toBe("<b>ABC</b> 123");
  expect(shown.querySelector("b")).toBeNull();
});

test("says who was told, how each was chosen, and whether their email went", async () => {
  signedInAs(staff, {});
  renderAt("/visits/5?site=1");

  const shown = await panel();
  const told = within(shown).getByRole("heading", {
    name: "Who was told",
  }).nextElementSibling;
  expect(
    within(told as HTMLElement)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Hal ExampleEmailed",
    "Dana ExampleHal Example away, so their backupEmail not sent yet",
    "desk@example.orgThe email couldn't be sent",
  ]);
});

test("opened from its address, the list shows behind it; closing goes back to the list", async () => {
  signedInAs(staff, {});
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  await panel();
  expect(await screen.findByRole("heading", { name: "1 visit" })).toBeDefined();
  await user.keyboard("{Escape}");

  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(window.location.pathname).toBe("/visits");
  expect(window.location.search).toBe("?site=1");
  await waitFor(() => {
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Alex Sample" }),
    );
  });
});

test("claims the visitor, says so, and lists the visit again", async () => {
  const claimed = {
    ...visit,
    claimedByName: "Sam Example",
    claimedAt: "2026-12-14T00:00:00Z",
  };
  const asked = signedInAs(staff, {
    "POST /api/visits/5/claim": ok({ alreadyClaimed: false, visit: claimed }),
  });
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  await user.click(
    within(shown).getByRole("button", { name: "Claim this visitor" }),
  );

  expect(
    await within(shown).findByText(
      "You've claimed this visitor. Anyone else who was told is being emailed that it's handled.",
    ),
  ).toBeDefined();
  expect(fact(shown, "Claimed")).toBe("By Sam Example, 10:00 am");
  expect(within(shown).getByText("On site")).toBeDefined();
  expect(
    within(shown).queryByRole("button", { name: "Claim this visitor" }),
  ).toBeNull();
  expect(asked).toContain("POST /api/visits/5/claim");
  await waitFor(() => {
    expect(
      asked.filter((path) => path === "/api/visits?siteId=1&date=2026-12-14"),
    ).toHaveLength(2);
  });
});

test("says when someone else claimed them first", async () => {
  signedInAs(staff, {
    "POST /api/visits/5/claim": ok({
      alreadyClaimed: true,
      visit: {
        ...visit,
        claimedByName: "Dana Example",
        claimedAt: "2026-12-13T23:30:00Z",
      },
    }),
  });
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  await user.click(
    within(shown).getByRole("button", { name: "Claim this visitor" }),
  );
  expect(
    await within(shown).findByText("Dana Example had already claimed them."),
  ).toBeDefined();
});

test("sets when they'll leave, as a time in the site's zone", async () => {
  const asked = signedInAs(staff, {
    "PATCH /api/visits/5/window": ok({
      ...visit,
      expectedOutAt: "2026-12-14T05:00:00Z",
    }),
  });
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  expect(chosenIn("Leaving at", shown)).toBe("5:00 pm");
  // Each quarter hour from now (10 am) to the latest the API takes.
  const times = await optionsIn(user, "Leaving at", shown);
  expect(times[0]).toBe("10:15 am");
  expect(times.at(-1)).toBe("5:30 pm");
  expect(times).toHaveLength(30);
  await choose(user, "Leaving at", "3:00 pm", shown);

  expect(
    await within(shown).findByText("They're expected to leave at 3:00 pm."),
  ).toBeDefined();
  expect(fact(shown, "Leaving by")).toBe("3:00 pm");
  expect(asked).toContain('PATCH /api/visits/5/window {"until":"15:00"}');
});

test("opens the times on the one already chosen", async () => {
  signedInAs(staff, {});
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  await user.click(menuButton("Leaving at", shown));
  const times = await screen.findAllByRole("menuitemradio");
  // In a browser, Primer focuses the first time when the menu opens;
  // happy-dom lays nothing out, so do that here. Thirty times run from
  // 10:15 am, so 5:00 pm is well down the list.
  act(() => {
    times[0]?.focus();
  });

  await waitFor(() => {
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
  });
  expect(document.activeElement?.textContent.trim()).toBe("5:00 pm");
});

test("shows a refused time beside its menu", async () => {
  signedInAs(staff, {
    "PATCH /api/visits/5/window": {
      status: 400,
      body: {
        error: {
          code: "bad_request",
          message: "That time has passed. Pick a time later today.",
          requestId: "r1",
          details: [{ path: "until", rule: "window_in_past" }],
        },
      },
    },
  });
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  await choose(user, "Leaving at", "10:15 am", shown);

  expect((await within(shown).findByRole("alert")).textContent).toBe(
    "That time has passed. Pick a time later today.",
  );
  expect(within(shown).queryByText("That didn't work")).toBeNull();
});

test("signs the visitor out only once it's confirmed", async () => {
  const asked = signedInAs(staff, {
    "POST /api/visits/5/sign-out": ok({
      alreadySignedOut: false,
      visit: {
        ...visit,
        status: "SIGNED_OUT",
        signedOutAt: "2026-12-14T00:00:00Z",
        signOutMethod: "DASHBOARD",
        signedOutBy: "sam.example@example.org",
      },
    }),
  });
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  await user.click(within(shown).getByRole("button", { name: "Sign out" }));
  const confirm = await screen.findByRole("dialog", {
    name: "Sign Alex Sample out?",
  });
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(asked.some((path) => path.startsWith("POST"))).toBe(false);

  await user.click(within(shown).getByRole("button", { name: "Sign out" }));
  await user.click(
    within(
      await screen.findByRole("dialog", { name: "Sign Alex Sample out?" }),
    ).getByRole("button", { name: "Sign them out" }),
  );

  expect(
    await within(shown).findByText("Alex Sample is signed out."),
  ).toBeDefined();
  expect(fact(shown, "Signed out")).toBe(
    "10:00 am, from the dashboard by sam.example@example.org",
  );
  // Nothing left to do.
  expect(
    within(shown).queryByRole("region", { name: "What you can do" }),
  ).toBeNull();
  expect(asked).toContain("POST /api/visits/5/sign-out");
});

test("shows the API's refusal of an action", async () => {
  signedInAs(staff, {
    "POST /api/visits/5/claim": {
      status: 403,
      body: {
        error: {
          code: "forbidden",
          message:
            "Only people in HRT can claim a visit, and your email doesn't match anyone active there.",
          requestId: "r2",
        },
      },
    },
  });
  renderAt("/visits/5?site=1");
  const user = userEvent.setup();

  const shown = await panel();
  await user.click(
    within(shown).getByRole("button", { name: "Claim this visitor" }),
  );
  expect(
    await within(shown).findByText(
      "Only people in HRT can claim a visit, and your email doesn't match anyone active there.",
    ),
  ).toBeDefined();
});

test("doesn't offer Claim to an admin who isn't in HRT, who can still sign out", async () => {
  signedInAs(
    {
      ...staff,
      email: "it.example@example.org",
      name: "IT Example",
      isAdmin: true,
      personId: null,
      siteId: null,
    },
    {},
  );
  renderAt("/visits/5?site=1");

  const shown = await panel();
  expect(within(shown).getByRole("button", { name: "Sign out" })).toBeDefined();
  expect(
    within(shown).getByRole("button", {
      name: (name) => name.startsWith("Leaving at"),
    }),
  ).toBeDefined();
  expect(
    within(shown).queryByRole("button", { name: "Claim this visitor" }),
  ).toBeNull();
});

test("offers nothing to do to someone who may only see the visit", async () => {
  signedInAs(staff, { "/api/visits/5": ok({ ...visit, canAct: false }) });
  renderAt("/visits/5?site=1");

  const shown = await panel();
  expect(
    within(shown).queryByRole("button", { name: "Claim this visitor" }),
  ).toBeNull();
  expect(within(shown).queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(
    within(shown).queryByRole("button", {
      name: (name) => name.startsWith("Leaving at"),
    }),
  ).toBeNull();
  expect(
    within(shown).getByRole("heading", { name: "Who was told" }),
  ).toBeDefined();
});

test("shows a visit at another site in that site's zone", async () => {
  signedInAs(staff, {
    "/api/visits/9": ok(
      aVisitDetail({
        id: 9,
        siteId: south.id,
        visitorName: "Morgan South",
        signedInAt: "2026-12-13T23:05:00Z",
        canAct: false,
      }),
    ),
  });
  renderAt("/visits/9?site=1");

  const shown = await screen.findByRole("dialog", { name: "Morgan South" });
  // 9:05 am in Brisbane is 10:05 am in Sydney's summer.
  expect(fact(shown, "Signed in")).toBe("10:05 am, at Front desk");
});

test("says when there's no such visit, or none they may see", async () => {
  signedInAs(staff, { "/api/visits/77": { status: 404 } });
  renderAt("/visits/77?site=1");

  expect(await screen.findByText("There's no visit here")).toBeDefined();
});

test("an address that isn't a visit's says so, asking nothing", async () => {
  const asked = signedInAs(staff, {});
  renderAt("/visits/abc?site=1");

  expect(await screen.findByText("There's no visit here")).toBeDefined();
  expect(asked.some((path) => path.startsWith("/api/visits/"))).toBe(false);
});

test("says when it's too late to change when they'll leave", async () => {
  signedInAs(staff, {
    // The latest it could end is already past.
    "/api/visits/5": ok({ ...visit, latestLeave: "2026-12-13T23:59:00Z" }),
  });
  renderAt("/visits/5?site=1");

  const shown = await panel();
  expect(
    within(shown).getByText("It's too late to change it today."),
  ).toBeDefined();
  expect(
    within(shown)
      .getByRole("button", { name: (name) => name.startsWith("Leaving at") })
      .hasAttribute("disabled"),
  ).toBe(true);
});
