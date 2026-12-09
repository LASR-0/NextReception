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
  recipients: [
    { kind: "PERSON", email: "sam.example@example.org", role: "RECIPIENT" },
  ],
};
const delivery: SetupButton = {
  ...base,
  id: 2,
  type: "DELIVERY",
  fields: [question("FULL_NAME", 20), question("COURIER", 21)],
  couriers: [
    { id: 5, name: "Example Freight", routing: "DISPATCH", isActive: true },
  ],
  recipients: [
    { kind: "PERSON", email: "sam.example@example.org", role: "RECIPIENT" },
  ],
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
  departments: [{ name: "Accounts", hidden: true }],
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
      buttons: [
        {
          ...notify,
          recipients: [
            {
              kind: "PERSON",
              email: " Sam.Example@Example.org ",
              role: "RECIPIENT",
            },
          ],
        },
        delivery,
        signOut,
      ],
    });
    expect(parsed.buttons[0]?.recipients).toMatchObject([
      { email: "sam.example@example.org" },
    ]);
  });

  test("reads a recipient with no kind as a person, as files before D85 wrote them", () => {
    const parsed = SiteSetup.parse({
      ...good,
      buttons: [
        {
          ...notify,
          recipients: [{ email: "sam.example@example.org", role: "RECIPIENT" }],
        },
        delivery,
        signOut,
      ],
    });
    expect(parsed).toEqual(good);
  });

  test("takes a department's managers and a job title as recipients (D85)", () => {
    const recipients = [
      {
        kind: "DEPARTMENT_MANAGERS",
        department: "Workshop",
        role: "RECIPIENT",
      },
      {
        kind: "JOB_TITLE",
        jobTitle: " Service Coordinator ",
        role: "FALLBACK",
      },
    ];
    const parsed = SiteSetup.parse({
      ...good,
      buttons: [{ ...notify, recipients }, delivery, signOut],
    });
    expect(parsed.buttons[0]?.recipients).toEqual([
      {
        kind: "DEPARTMENT_MANAGERS",
        department: "Workshop",
        role: "RECIPIENT",
      },
      { kind: "JOB_TITLE", jobTitle: "Service Coordinator", role: "FALLBACK" },
    ]);
  });

  test("refuses a recipient of a kind it doesn't know, or with the wrong field for its kind", () => {
    for (const recipient of [
      { kind: "TEAM", email: "sam@example.org", role: "RECIPIENT" },
      { kind: "JOB_TITLE", email: "sam@example.org", role: "RECIPIENT" },
      { kind: "DEPARTMENT_MANAGERS", jobTitle: "Driver", role: "RECIPIENT" },
    ]) {
      expect(
        rulesOf({
          ...good,
          buttons: [{ ...notify, recipients: [recipient] }, delivery, signOut],
        }).length,
      ).toBeGreaterThan(0);
    }
  });

  test("refuses a department or job title listed twice in a role, ignoring case", () => {
    expect(
      rulesOf({
        ...good,
        buttons: [
          {
            ...notify,
            recipients: [
              {
                kind: "DEPARTMENT_MANAGERS",
                department: "Workshop",
                role: "RECIPIENT",
              },
              {
                kind: "DEPARTMENT_MANAGERS",
                department: "WORKSHOP",
                role: "RECIPIENT",
              },
              { kind: "JOB_TITLE", jobTitle: "Driver", role: "RECIPIENT" },
              { kind: "JOB_TITLE", jobTitle: "driver", role: "RECIPIENT" },
              { kind: "JOB_TITLE", jobTitle: "driver", role: "FALLBACK" },
            ],
          },
          delivery,
          signOut,
        ],
      }),
    ).toEqual([
      { path: ["buttons", 0, "recipients", 1], rule: "listed_twice" },
      { path: ["buttons", 0, "recipients", 3], rule: "listed_twice" },
    ]);
  });

  test("refuses a department's contacts: they're its HRT managers (D84)", () => {
    expect(
      rulesOf({
        ...good,
        departments: [
          { name: "Workshop", hidden: false, contacts: ["sam@example.org"] },
        ],
      }),
    ).toEqual([{ path: ["departments", 0], rule: "unrecognized_keys" }]);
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
              {
                kind: "PERSON",
                email: "sam.example@example.org",
                role: "RECIPIENT",
              },
              {
                kind: "PERSON",
                email: "SAM.example@example.org",
                role: "RECIPIENT",
              },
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
        departments: [...good.departments, { name: "ACCOUNTS", hidden: false }],
      },
      ["departments", 1, "name"],
      "listed_twice",
    ],
    [
      "something that isn't an email address",
      {
        ...good,
        buttons: [
          {
            ...notify,
            recipients: [
              { kind: "PERSON", email: "Sam Example", role: "RECIPIENT" },
            ],
          },
          delivery,
          signOut,
        ],
      },
      ["buttons", 0, "recipients", 0, "email"],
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
