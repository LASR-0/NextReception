import { describe, expect, test } from "vitest";
import { type SetupButton, SiteSetup } from "./index.js";

// The setup file's schema (brief 2, F2): its own rules, on top of each
// button's. Every name and address here is invented.

const question = (
  type: SetupButton["fields"][number]["type"],
  id?: number,
) => ({
  ...(id === undefined ? {} : { id }),
  type,
  title: `The ${type} question`,
  placeholder: null,
  required: true,
  isActive: true,
});

const base = {
  isActive: true,
  internalName: "Help",
  label: "I need help",
  description: "Not sure who to see",
  iconPreset: null,
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Thanks",
  thanksBody: "Someone will be with you soon.",
  returningVisitors: false,
  deliveryDirections: null,
  fields: [],
  couriers: [],
  recipients: [],
} satisfies Omit<SetupButton, "type">;

const notify: SetupButton = {
  ...base,
  id: 1,
  type: "NOTIFY",
  fields: [question("FULL_NAME", 10)],
  recipients: [{ email: "sam.example@example.org", role: "RECIPIENT" }],
};
const delivery: SetupButton = {
  ...base,
  id: 2,
  type: "DELIVERY",
  fields: [question("FULL_NAME", 20), question("COURIER", 21)],
  couriers: [
    { id: 5, name: "Example Freight", routing: "DISPATCH", isActive: true },
  ],
  recipients: [{ email: "sam.example@example.org", role: "RECIPIENT" }],
};
const signOut: SetupButton = {
  ...base,
  id: 3,
  type: "SIGN_OUT",
  description: null,
};

const good = {
  format: 1,
  settings: {
    displayName: "Example North",
    timezone: "Australia/Brisbane",
    endOfDaySignOut: "23:59",
    signOutReminderAt: null,
    workdayEndsAt: "17:00",
    welcomeText: "Welcome",
    buttonScreenText: "",
    layout: "LOGO_TEXT",
    startButtonLabel: "Sign in",
    themeMode: "LIGHT",
    collectionNotice: "We collect your name.",
    returningVisitorDays: 90,
    showSignOutButton: false,
    wakeEnabled: true,
    idleTimeoutSeconds: 30,
    receptionPhone: null,
  },
  buttons: [notify, delivery, signOut],
  departments: [
    { name: "Workshop", hidden: false, contacts: ["sam.example@example.org"] },
    { name: "Accounts", hidden: true, contacts: [] },
  ],
} satisfies SiteSetup;

const rulesOf = (setup: unknown) =>
  SiteSetup.safeParse(setup).error?.issues.map((issue) => ({
    path: issue.path,
    rule: (issue as { params?: { rule?: string } }).params?.rule ?? issue.code,
  })) ?? [];

describe("SiteSetup", () => {
  test("accepts a whole site's setup", () => {
    expect(SiteSetup.parse(good)).toEqual(good);
  });

  test("gives a file from before working day ends none (D79)", () => {
    const older: Partial<typeof good.settings> = { ...good.settings };
    delete older.workdayEndsAt;
    expect(SiteSetup.parse({ ...good, settings: older }).settings).toEqual({
      ...good.settings,
      workdayEndsAt: null,
    });
  });

  test("keeps addresses in lower case, trimmed", () => {
    const parsed = SiteSetup.parse({
      ...good,
      departments: [
        {
          name: "Workshop",
          hidden: false,
          contacts: [" Sam.Example@Example.org "],
        },
      ],
    });
    expect(parsed.departments[0]?.contacts).toEqual([
      "sam.example@example.org",
    ]);
  });

  test("checks each button's own rules, naming the button", () => {
    expect(
      rulesOf({
        ...good,
        buttons: [{ ...notify, description: null }, delivery, signOut],
      }),
    ).toEqual([
      { path: ["buttons", 0, "description"], rule: "description_required" },
    ]);
  });

  test("treats one address as one person in a button", () => {
    expect(
      rulesOf({
        ...good,
        buttons: [
          {
            ...notify,
            recipients: [
              { email: "sam.example@example.org", role: "RECIPIENT" },
              { email: "SAM.example@example.org", role: "RECIPIENT" },
            ],
          },
          signOut,
        ],
      }),
    ).toEqual([
      { path: ["buttons", 0, "recipients", 1], rule: "listed_twice" },
    ]);
  });

  test.each([
    [
      "a second sign-out button",
      { ...good, buttons: [notify, signOut, { ...signOut, id: 4 }] },
      ["buttons", 2, "type"],
      "one_sign_out_per_site",
    ],
    [
      "no way to sign out (D46)",
      { ...good, buttons: [notify, { ...signOut, isActive: false }] },
      ["settings", "showSignOutButton"],
      "needs_a_way_to_sign_out",
    ],
    [
      "a button id twice",
      { ...good, buttons: [notify, { ...delivery, id: 1 }, signOut] },
      ["buttons", 1, "id"],
      "listed_twice",
    ],
    [
      "a question id in two buttons",
      {
        ...good,
        buttons: [
          notify,
          {
            ...delivery,
            fields: [question("FULL_NAME", 10), question("COURIER")],
          },
          signOut,
        ],
      },
      ["buttons", 1, "fields", 0, "id"],
      "listed_twice",
    ],
    [
      "a department twice, in any case",
      {
        ...good,
        departments: [
          ...good.departments,
          { name: "WORKSHOP", hidden: true, contacts: [] },
        ],
      },
      ["departments", 2, "name"],
      "listed_twice",
    ],
    [
      "a contact twice",
      {
        ...good,
        departments: [
          {
            name: "Workshop",
            hidden: false,
            contacts: ["sam.example@example.org", "sam.example@example.org"],
          },
        ],
      },
      ["departments", 0, "contacts", 1],
      "listed_twice",
    ],
    [
      "something that isn't an email address",
      {
        ...good,
        departments: [
          { name: "Workshop", hidden: false, contacts: ["Sam Example"] },
        ],
      },
      ["departments", 0, "contacts", 0],
      "invalid_format",
    ],
    ["another format", { ...good, format: 2 }, ["format"], "invalid_value"],
    ["a field it doesn't take", { ...good, site: 1 }, [], "unrecognized_keys"],
    [
      "a button field it doesn't take",
      { ...good, buttons: [{ ...notify, position: 0 }, signOut] },
      ["buttons", 0],
      "unrecognized_keys",
    ],
  ])("refuses %s", (_, setup, path, rule) => {
    expect(rulesOf(setup)).toEqual([{ path, rule }]);
  });
});
