import type {
  AwayStatus,
  BackupStatus,
  EmailChain,
  Me,
} from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { awayFor } from "./test/people.js";
import {
  type FakeAnswer,
  fakeApi,
  menuButton,
  ok,
  renderAt,
} from "./test/render.js";

// The You page (brief 5, D3): anyone HRT has sets their own away period
// and backup, and sees who gets their emails now. Invented organisation,
// people, departments and sites.

const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const sam: Me = {
  email: "sam.example@example.org",
  name: "Sam Example",
  isAdmin: false,
  hasSiteRole: false,
  personId: 1,
  siteId: north.id,
  sites: [north],
};

const summary = (id: number, name: string) => ({
  id,
  name,
  departmentName: "Workshop",
  locationName: "Example North",
  isActive: true,
});
const away: AwayStatus = {
  personId: 1,
  away: awayFor("2026-12-14", "2026-12-18"),
};
const notAway: AwayStatus = { personId: 1, away: null };
const withBea: BackupStatus = {
  personId: 1,
  backupPersonId: 2,
  backupName: "Bea Example",
};
const noBackup: BackupStatus = {
  personId: 1,
  backupPersonId: null,
  backupName: null,
};
const toBea: EmailChain = {
  personId: 1,
  steps: [
    {
      person: summary(1, "Sam Example"),
      unavailable: "AWAY",
      awayUntil: "2026-12-18",
    },
    { person: summary(2, "Bea Example"), unavailable: null, awayUntil: null },
  ],
  end: "TOLD",
  loopsTo: null,
};
const toSam: EmailChain = {
  personId: 1,
  steps: [
    { person: summary(1, "Sam Example"), unavailable: null, awayUntil: null },
  ],
  end: "TOLD",
  loopsTo: null,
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
    "/api/me/away": ok(away),
    "/api/me/backup": ok(withBea),
    "/api/me/chain": ok(toBea),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const section = async (heading: string) => {
  const found = (await screen.findByRole("heading", { name: heading })).closest(
    "section",
  );
  if (found === null) throw new Error(`No section ${heading}`);
  return found;
};
const fetchedAgain = (asked: string[]) =>
  asked.filter((a) => a === "/api/me/chain").length;

// The account's facts, a label and its value to each row.
const facts = (panel: HTMLElement) => {
  const labels = [...panel.querySelectorAll("dt")].map((dt) => dt.textContent);
  const values = [...panel.querySelectorAll("dd")].map((dd) => dd.textContent);
  return labels.map((label, index) => [label, values[index]]);
};

test("your account says who you are, what you can do and your site", async () => {
  signedInAs(sam);
  renderAt("/you");

  expect(facts(await section("Your account"))).toEqual([
    ["Name", "Sam Example"],
    ["Email", "sam.example@example.org"],
    ["Role", "Staff"],
    ["Site", "Example North"],
  ]);
});

test("an admin, a warden and someone HRT doesn't have are told so", async () => {
  signedInAs({ ...sam, isAdmin: true });
  const first = renderAt("/you");
  expect(facts(await section("Your account"))[2]).toEqual(["Role", "Admin"]);
  first.unmount();

  signedInAs({ ...sam, hasSiteRole: true });
  const second = renderAt("/you");
  expect(facts(await section("Your account"))[2]).toEqual([
    "Role",
    "Warden or super user",
  ]);
  second.unmount();

  signedInAs({ ...sam, name: null, personId: null, siteId: null });
  renderAt("/you");
  const account = await section("Your account");
  expect(facts(account)[0]).toEqual(["Name", "Not in HRT"]);
  expect(facts(account)[3]).toEqual(["Site", "None"]);
});

test("shows who gets your emails now, your away period and your backup", async () => {
  signedInAs(sam);
  renderAt("/you");

  const chain = await section("Who gets your email right now");
  await waitFor(() => {
    expect(within(chain).getAllByRole("listitem")).toHaveLength(2);
  });
  expect(
    within(chain)
      .getAllByRole("listitem")
      .map((item) => item.textContent.trim()),
  ).toEqual([
    "Sam Example (away until Fri 18 Dec)",
    "Bea Example Gets the email",
  ]);

  const yourAway = await section("Away");
  expect(within(yourAway).getByText("Away until Fri 18 Dec")).toBeDefined();
  expect(
    within(yourAway).getByText(
      "Your emails go to your backup while you're away.",
    ),
  ).toBeDefined();

  const yourBackup = await section("Backup");
  expect(within(yourBackup).getByText("Bea Example")).toBeDefined();
  expect(
    within(yourBackup).getByText(
      "Gets your emails when you can't be told, such as while you're away.",
    ),
  ).toBeDefined();
});

test("sets your away period from the calendar", async () => {
  const asked = signedInAs(sam, {
    "/api/me/away": ok(notAway),
    "/api/me/chain": ok(toSam),
    "PUT /api/me/away": ok(away),
  });
  renderAt("/you");
  const user = userEvent.setup();
  const yourAway = await section("Away");
  expect(
    within(yourAway).getByText(
      "While you're away, your emails go to your backup instead.",
    ),
  ).toBeDefined();

  await user.click(menuButton("Last day away", yourAway));
  const calendar = await screen.findByRole("dialog", { name: "Last day away" });
  await user.click(
    within(calendar).getByRole("button", {
      name: (name) => name.includes("18 December 2026"),
    }),
  );
  const before = fetchedAgain(asked);
  await user.click(within(yourAway).getByRole("button", { name: "Set away" }));
  expect(asked).toContain(
    'PUT /api/me/away {"firstDay":"2026-12-14","lastDay":"2026-12-18"}',
  );
  await waitFor(() => {
    expect(fetchedAgain(asked)).toBe(before + 1);
  });
});

test("ends your away period", async () => {
  const asked = signedInAs(sam, { "DELETE /api/me/away": ok(notAway) });
  renderAt("/you");
  const user = userEvent.setup();
  const yourAway = await section("Away");

  const before = fetchedAgain(asked);
  await user.click(
    within(yourAway).getByRole("button", { name: "End it now" }),
  );
  expect(asked).toContain("DELETE /api/me/away");
  await waitFor(() => {
    expect(fetchedAgain(asked)).toBe(before + 1);
  });
});

test("chooses a backup from your own search, showing a loop's refusal", async () => {
  const asked = signedInAs(sam, {
    "/api/me/backup": ok(noBackup),
    "/api/me/backup-choices?query=bea": ok({
      people: [summary(2, "Bea Example")],
      more: false,
    }),
    "PUT /api/me/backup": refusal(
      400,
      "bad_request",
      "That makes a loop: Bea Example's backups lead back to Sam Example.",
      "backupPersonId",
      "backup_loop",
    ),
  });
  renderAt("/you");
  const user = userEvent.setup();
  const yourBackup = await section("Backup");
  expect(within(yourBackup).getByText("None")).toBeDefined();

  await user.click(
    within(yourBackup).getByRole("button", { name: "Choose a backup" }),
  );
  await user.type(
    await screen.findByRole("combobox", { name: "Search by name" }),
    "bea",
  );
  await user.click(await screen.findByRole("option", { name: /Bea Example/ }));

  // Your own search, not the admins' search of everyone.
  expect(asked).toContain("/api/me/backup-choices?query=bea");
  expect(asked.some((a) => a.startsWith("/api/people"))).toBe(false);
  expect(asked).toContain('PUT /api/me/backup {"backupPersonId":2}');
  expect((await within(yourBackup).findByRole("alert")).textContent).toBe(
    "That makes a loop: Bea Example's backups lead back to Sam Example.",
  );
});

test("removes your backup", async () => {
  const asked = signedInAs(sam, {
    "DELETE /api/me/backup": ok(noBackup),
  });
  renderAt("/you");
  const user = userEvent.setup();
  const yourBackup = await section("Backup");

  const before = fetchedAgain(asked);
  await user.click(within(yourBackup).getByRole("button", { name: "Remove" }));
  expect(asked).toContain("DELETE /api/me/backup");
  await waitFor(() => {
    expect(fetchedAgain(asked)).toBe(before + 1);
  });
});

test("someone HRT doesn't have is told why there's nothing to set", async () => {
  const asked = signedInAs({
    ...sam,
    email: "visitor.desk@example.org",
    name: null,
    personId: null,
  });
  renderAt("/you");

  expect(
    await screen.findByText(
      "Your email doesn't match anyone in HRT, so you have no away period or backup here. If you think it should, ask an admin to check your email address on the People page.",
    ),
  ).toBeDefined();
  expect(screen.queryByRole("heading", { name: "Away" })).toBeNull();
  expect(asked.some((a) => a.startsWith("/api/me/"))).toBe(false);
});
