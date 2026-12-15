import type {
  EmailChain,
  HrtSyncStatus,
  Me,
  SitePeople,
} from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aPerson, awayFor } from "./test/people.js";
import {
  type FakeAnswer,
  fakeApi,
  menuButton,
  ok,
  renderAt,
} from "./test/render.js";

// A person's panel on the People page (brief 5, D2): who gets their email
// now, and an admin's changes to their email, away period and backup.
// Invented organisation, people, departments and sites.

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

const TODAY = "2026-12-14";
const bea = aPerson({ id: 2, name: "Bea Example", jobTitle: "Clerk" });
const sam = aPerson({
  id: 1,
  name: "Sam Example",
  email: "sam.example@example.org",
  departmentName: "Workshop",
  jobTitle: "Fitter",
  unavailable: "AWAY",
  away: awayFor(TODAY, "2026-12-18"),
  backupPersonId: bea.id,
  backupName: bea.name,
});
const old = aPerson({
  id: 3,
  name: "Old Example",
  isActive: false,
  unavailable: "INACTIVE",
});
const listed: SitePeople = {
  siteId: north.id,
  today: TODAY,
  people: [bea, old, sam],
};
const summary = (person: { id: number; name: string }) => ({
  id: person.id,
  name: person.name,
  departmentName: "Workshop",
  locationName: "Example North",
  isActive: true,
});
const samsChain: EmailChain = {
  personId: sam.id,
  steps: [
    { person: summary(sam), unavailable: "AWAY", awayUntil: "2026-12-18" },
    { person: summary(bea), unavailable: null, awayUntil: null },
  ],
  end: "TOLD",
  loopsTo: null,
};
const synced: HrtSyncStatus = {
  running: false,
  runningSince: null,
  lastSucceededAt: null,
  lastRun: null,
};

// The API's refusal of a change, as its error body has it.
const refusal = (
  status: number,
  code: string,
  message: string,
  path: string,
  rule: string,
): FakeAnswer => ({
  status,
  body: {
    error: { code, message, requestId: "req-1", details: [{ path, rule }] },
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
    "/api/hrt-sync": ok(synced),
    "/api/sites/1/people": ok(listed),
    "/api/people/1/chain": ok(samsChain),
    "/api/people/2/chain": ok({
      personId: bea.id,
      steps: [{ person: summary(bea), unavailable: null, awayUntil: null }],
      end: "TOLD",
      loopsTo: null,
    }),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const panel = (name: string) => screen.findByRole("dialog", { name });
const section = (within_: HTMLElement, heading: string) => {
  const found = within(within_)
    .getByRole("heading", { name: heading })
    .closest("section");
  if (found === null) throw new Error(`No section ${heading}`);
  return found;
};
const listedAgain = (asked: string[]) =>
  asked.filter((a) => a === "/api/sites/1/people").length;

test("a name opens their panel at their own address, saying who gets their email", async () => {
  signedInAs(admin);
  renderAt("/people?site=1");
  const user = userEvent.setup();

  await user.click(await screen.findByRole("link", { name: "Sam Example" }));
  const shown = await panel("Sam Example");
  expect(window.location.pathname).toBe("/people/1");
  expect(window.location.search).toBe("?site=1");
  expect(within(shown).getByText("Workshop · Fitter")).toBeDefined();

  const chain = section(shown, "Who gets the email right now");
  await waitFor(() => {
    expect(within(chain).getAllByRole("listitem")).toHaveLength(2);
  });
  const steps = within(chain)
    .getAllByRole("listitem")
    .map((item) => item.textContent.trim());
  expect(steps).toEqual([
    "Sam Example (away until Fri 18 Dec)",
    "Bea Example Gets the email",
  ]);

  // Escape, not the Close button: its tooltip opens on focus, and the
  // popover polyfill never returns under happy-dom.
  await user.keyboard("{Escape}");
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(window.location.pathname).toBe("/people");
  expect(window.location.search).toBe("?site=1");
});

test("a chain that reaches nobody says so, and where the email goes instead", async () => {
  signedInAs(admin, {
    "/api/people/1/chain": ok({
      ...samsChain,
      steps: [
        samsChain.steps[0],
        { person: summary(bea), unavailable: "AWAY", awayUntil: TODAY },
      ],
      end: "LOOP",
      loopsTo: sam.id,
    }),
  });
  renderAt("/people/1?site=1");

  const shown = await panel("Sam Example");
  expect(await within(shown).findByText("Nobody can be told")).toBeDefined();
  expect(
    within(shown).getByText(
      "Nobody down this chain can be told now: Bea Example's backup is Sam Example, so it comes back round. A visitor's email goes to the button's fallback group instead.",
    ),
  ).toBeDefined();
});

test("sets an email override, showing a refusal against the field", async () => {
  const asked = signedInAs(admin, {
    "PUT /api/people/1/email": refusal(
      409,
      "conflict",
      "Another active person already has that address.",
      "emailOverride",
      "email_in_use",
    ),
  });
  renderAt("/people/1?site=1");
  const user = userEvent.setup();
  const email = section(await panel("Sam Example"), "Email");
  expect(within(email).getByText("Made from their name in HRT.")).toBeDefined();

  await user.click(within(email).getByRole("button", { name: "Change" }));
  const field = within(email).getByRole("textbox", { name: "Email address" });
  await user.clear(field);
  await user.type(field, "sam@example.net");
  await user.click(within(email).getByRole("button", { name: "Save" }));

  expect(asked).toContain(
    'PUT /api/people/1/email {"emailOverride":"sam@example.net"}',
  );
  expect(
    await within(email).findByText(
      "Another active person already has that address.",
    ),
  ).toBeDefined();
});

test("an override shows HRT's address, and can go back to it", async () => {
  const asked = signedInAs(admin, {
    "/api/sites/1/people": ok({
      ...listed,
      people: [
        bea,
        old,
        {
          ...sam,
          email: "sam@example.net",
          emailOverridden: true,
          derivedEmail: "sam.example@example.org",
        },
      ],
    }),
    "DELETE /api/people/1/email": ok({
      personId: 1,
      derivedEmail: "sam.example@example.org",
      emailOverride: null,
      email: "sam.example@example.org",
    }),
  });
  renderAt("/people/1?site=1");
  const user = userEvent.setup();
  const email = section(await panel("Sam Example"), "Email");

  expect(
    within(email).getByText(
      "Set here. HRT's rule gives sam.example@example.org.",
    ),
  ).toBeDefined();
  const before = listedAgain(asked);
  await user.click(
    within(email).getByRole("button", { name: "Use HRT's address" }),
  );
  expect(asked).toContain("DELETE /api/people/1/email");
  await waitFor(() => {
    expect(listedAgain(asked)).toBe(before + 1);
  });
});

test("sets an away period from the calendar, and ends one", async () => {
  const asked = signedInAs(admin, {
    "PUT /api/people/2/away": ok({ personId: 2, away: null }),
    "DELETE /api/people/1/away": ok({ personId: 1, away: null }),
  });
  renderAt("/people/2?site=1");
  const user = userEvent.setup();
  const away = section(await panel("Bea Example"), "Away");

  // Today to today at first; days before today can't be picked.
  await user.click(menuButton("Last day away", away));
  const calendar = await screen.findByRole("dialog", { name: "Last day away" });
  const day = (date: string) =>
    within(calendar).getByRole("button", {
      name: (name) => name.includes(date),
    });
  expect(day("13 December 2026").hasAttribute("disabled")).toBe(true);
  await user.click(day("18 December 2026"));
  await user.click(within(away).getByRole("button", { name: "Set away" }));
  expect(asked).toContain(
    'PUT /api/people/2/away {"firstDay":"2026-12-14","lastDay":"2026-12-18"}',
  );

  renderAt("/people/1?site=1");
  const samsAway = section(await panel("Sam Example"), "Away");
  expect(within(samsAway).getByText("Away until Fri 18 Dec")).toBeDefined();
  await user.click(
    within(samsAway).getByRole("button", { name: "End it now" }),
  );
  expect(asked).toContain("DELETE /api/people/1/away");
});

test("an away period the API refuses says why", async () => {
  signedInAs(admin, {
    "PUT /api/people/2/away": refusal(
      400,
      "bad_request",
      "The last day away can be at most 90 days from today.",
      "lastDay",
      "too_far_ahead",
    ),
  });
  renderAt("/people/2?site=1");
  const user = userEvent.setup();
  const away = section(await panel("Bea Example"), "Away");

  await user.click(within(away).getByRole("button", { name: "Set away" }));
  expect((await within(away).findByRole("alert")).textContent).toBe(
    "The last day away can be at most 90 days from today.",
  );
});

test("chooses a backup by searching, showing a loop's refusal, and removes one", async () => {
  const asked = signedInAs(admin, {
    "/api/people?query=sam&siteId=1": ok({
      people: [
        {
          id: 1,
          name: "Sam Example",
          departmentName: "Workshop",
          locationName: "Example North",
          isActive: true,
        },
        {
          id: 9,
          name: "Sam Gone",
          departmentName: "Workshop",
          locationName: "Example North",
          isActive: false,
        },
      ],
      more: false,
    }),
    "PUT /api/people/2/backup": refusal(
      400,
      "bad_request",
      "That makes a loop: Sam Example's backups lead back to Bea Example.",
      "backupPersonId",
      "backup_loop",
    ),
    "DELETE /api/people/1/backup": ok({
      personId: 1,
      backupPersonId: null,
      backupName: null,
    }),
  });
  renderAt("/people/2?site=1");
  const user = userEvent.setup();
  const backup = section(await panel("Bea Example"), "Backup");
  expect(within(backup).getByText("None")).toBeDefined();

  await user.click(
    within(backup).getByRole("button", { name: "Choose a backup" }),
  );
  await user.type(
    await screen.findByRole("combobox", { name: "Search by name" }),
    "sam",
  );
  // Someone no longer active can't be a backup, so isn't offered.
  const option = await screen.findByRole("option", { name: /Sam Example/ });
  expect(screen.queryByRole("option", { name: /Sam Gone/ })).toBeNull();
  await user.click(option);

  expect(asked).toContain('PUT /api/people/2/backup {"backupPersonId":1}');
  expect((await within(backup).findByRole("alert")).textContent).toBe(
    "That makes a loop: Sam Example's backups lead back to Bea Example.",
  );

  renderAt("/people/1?site=1");
  const samsBackup = section(await panel("Sam Example"), "Backup");
  expect(within(samsBackup).getByText("Bea Example")).toBeDefined();
  await user.click(within(samsBackup).getByRole("button", { name: "Remove" }));
  expect(asked).toContain("DELETE /api/people/1/backup");
});

test("someone no longer active can't be changed, and their chain still shows", async () => {
  signedInAs(admin, {
    "/api/people/3/chain": ok({
      personId: 3,
      steps: [
        { person: summary(old), unavailable: "INACTIVE", awayUntil: null },
      ],
      end: "RUNS_OUT",
      loopsTo: null,
    }),
  });
  renderAt("/people/3?site=1");

  const shown = await panel("Old Example");
  expect(
    await within(shown).findByText(
      "Nobody down this chain can be told now, and Old Example has no backup. A visitor's email goes to the button's fallback group instead.",
    ),
  ).toBeDefined();
  expect(within(shown).queryByRole("heading", { name: "Email" })).toBeNull();
  expect(within(shown).queryByRole("button", { name: "Change" })).toBeNull();
});

test("someone not at the site says so", async () => {
  signedInAs(admin);
  renderAt("/people/77?site=1");

  const shown = await panel("Person");
  expect(await within(shown).findByText("There's no one here")).toBeDefined();
});
