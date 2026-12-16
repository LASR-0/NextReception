import { introducedIn, KioskConfig } from "@nextreception/contract";
import { describe, expect, test } from "vitest";
import {
  buildKioskConfig,
  type IntroducedIn,
  type KioskSetup,
} from "./kiosk-config.js";

// The KioskConfig builder (brief 2, F1) on a setup made here. Every name
// in it is invented.

type SetupButton = KioskSetup["buttons"][number];
type SetupField = SetupButton["fields"][number];

const question = (
  id: number,
  type: SetupField["type"],
  extra: Partial<SetupField> = {},
): SetupField => ({
  id,
  type,
  title: `The ${type} question`,
  placeholder: null,
  required: true,
  isActive: true,
  ...extra,
});

// A question as the kiosk gets it: with no on/off switch, as only the
// questions that are on are sent.
const asked = (field: SetupField) => {
  const sent: Partial<SetupField> = { ...field };
  delete sent.isActive;
  return sent;
};

const button = (
  id: number,
  type: SetupButton["type"],
  extra: Partial<SetupButton> = {},
): SetupButton => ({
  id,
  type,
  label: `Button ${String(id)}`,
  description: "What it's for",
  iconPreset: "INFO",
  isActive: true,
  hostScope: null,
  thanksHeader: "Thanks",
  thanksBody: "Please take a seat.",
  returningVisitors: false,
  deliveryDirections: null,
  directionsImageId: null,
  fields: [question(id * 10, "FULL_NAME")],
  couriers: [],
  ...extra,
});

const setup: KioskSetup = {
  site: {
    displayName: "Example North",
    timezone: "Australia/Brisbane",
    layout: "TEXT_LOGO",
    welcomeText: "Welcome",
    buttonScreenText: "What brings you in?",
    startButtonLabel: "Sign in",
    themeMode: "DARK",
    collectionNotice: "We collect your name to know who is on site.",
    showSignOutButton: true,
    wakeEnabled: false,
    idleTimeoutSeconds: 60,
    receptionPhone: "0700000000",
  },
  organisation: {
    logoUrl: "/api/organisation/logo?v=abc",
    theme: {
      light: { "fgColor-accent": "#7a3e9d" },
      dark: { "fgColor-accent": "#c08ee0" },
    },
  },
  imageUrl: (id) => `/images/${String(id)}`,
  buttons: [
    button(1, "CHECK_IN", {
      hostScope: "BOTH",
      returningVisitors: true,
      fields: [
        question(11, "EMAIL"),
        question(12, "FULL_NAME"),
        question(13, "HOST"),
        question(14, "CHOICE", { options: ["Yes", "No"] }),
        // Switched off (D67): not asked, so never sent.
        question(15, "DATE", { isActive: false }),
      ],
    }),
    button(2, "NOTIFY", { isActive: false }),
    button(3, "DELIVERY", {
      // For Example Parts, which goes to the person picked (D66).
      hostScope: "PEOPLE",
      fields: [
        question(31, "FULL_NAME"),
        question(32, "COURIER"),
        question(33, "HOST"),
      ],
      couriers: [
        {
          id: 4,
          name: "Example Freight",
          routing: "DISPATCH",
          isActive: true,
          logoImageId: 40,
        },
        {
          id: 5,
          name: "Example Food",
          routing: "RECIPIENT",
          isActive: false,
          logoImageId: null,
        },
        {
          id: 6,
          name: "Example Parts",
          routing: "RECIPIENT",
          isActive: true,
          logoImageId: null,
        },
      ],
      deliveryDirections: "Drive round to the back.",
      directionsImageId: 41,
    }),
    button(4, "NOTIFY", { iconPreset: null }),
    button(5, "SIGN_OUT", { description: null, fields: [] }),
  ],
  departments: [
    { id: 3, name: "Workshop", hidden: false },
    { id: 1, name: "Accounts", hidden: false },
    { id: 2, name: "Purchasing", hidden: true },
  ],
};

describe("buildKioskConfig", () => {
  const config = buildKioskConfig(setup, 1);

  test("gives a configuration the contract accepts", () => {
    expect(KioskConfig.parse(config)).toEqual(config);
    expect(config.version).toBe(1);
  });

  test("gives the home screen as set", () => {
    expect(config.site).toEqual({
      ...setup.site,
      logoUrl: "/api/organisation/logo?v=abc",
    });
  });

  test("gives the organisation's colours, light and dark (D120)", () => {
    expect(config.theme).toEqual({
      light: { "fgColor-accent": "#7a3e9d" },
      dark: { "fgColor-accent": "#c08ee0" },
    });
  });

  test("gives the active buttons in order, each as its type", () => {
    expect(config.buttons.map((b) => [b.id, b.type])).toEqual([
      [1, "CHECK_IN"],
      [3, "DELIVERY"],
      [4, "NOTIFY"],
      [5, "SIGN_OUT"],
    ]);
    expect(config.buttons[0]).toEqual({
      type: "CHECK_IN",
      id: 1,
      label: "Button 1",
      description: "What it's for",
      iconPreset: "INFO",
      thanksHeader: "Thanks",
      thanksBody: "Please take a seat.",
      returningVisitors: true,
      hostScope: "BOTH",
      fields: [
        question(11, "EMAIL"),
        question(12, "FULL_NAME"),
        question(13, "HOST"),
        question(14, "CHOICE", { options: ["Yes", "No"] }),
      ].map(asked),
    });
    expect(config.buttons[3]).toEqual({
      type: "SIGN_OUT",
      id: 5,
      label: "Button 5",
      description: null,
      iconPreset: "INFO",
      thanksHeader: "Thanks",
      thanksBody: "Please take a seat.",
    });
  });

  test("leaves out inactive couriers, and a button's icon when it has none", () => {
    const delivery = config.buttons.find((b) => b.type === "DELIVERY");
    expect(delivery?.couriers).toEqual([
      {
        id: 4,
        name: "Example Freight",
        routing: "DISPATCH",
        logoUrl: "/images/40",
      },
      { id: 6, name: "Example Parts", routing: "RECIPIENT", logoUrl: null },
    ]);
    expect(delivery).toMatchObject({
      deliveryDirections: "Drive round to the back.",
      directionsPhotoUrl: "/images/41",
    });
    expect(config.buttons[2]).not.toHaveProperty("iconPreset");
  });

  test("gives a delivery button's host scope only when it asks who it's for (D66)", () => {
    const delivery = config.buttons.find((b) => b.type === "DELIVERY");
    expect(delivery).toMatchObject({ hostScope: "PEOPLE" });

    const noHostQuestion = buildKioskConfig(
      {
        ...setup,
        buttons: setup.buttons.map((b) =>
          b.type === "DELIVERY"
            ? { ...b, fields: b.fields.filter((f) => f.type !== "HOST") }
            : b,
        ),
      },
      1,
    ).buttons.find((b) => b.type === "DELIVERY");
    expect(noHostQuestion).toBeDefined();
    expect(noHostQuestion).not.toHaveProperty("hostScope");
  });

  test("gives the departments not hidden, by name", () => {
    expect(config.departments).toEqual([
      { id: 1, name: "Accounts" },
      { id: 3, name: "Workshop" },
    ]);
  });
});

// A stand-in version 2, as if each of these had been added after the
// first kiosk app was built.
const withVersion2 = (
  table: keyof IntroducedIn,
  value: string | number,
): IntroducedIn => ({
  ...introducedIn,
  [table]: { ...introducedIn[table], [value]: 2 },
});

describe("for an older kiosk (D57)", () => {
  const ids = (introduced: IntroducedIn, version: number) =>
    buildKioskConfig(setup, version, introduced).buttons.map((b) => b.id);

  test("leaves out a button of a newer type", () => {
    const introduced = withVersion2("ButtonType", "NOTIFY");
    expect(ids(introduced, 1)).toEqual([1, 3, 5]);
    expect(ids(introduced, 2)).toEqual([1, 3, 4, 5]);
  });

  test("leaves out a button asking a newer question", () => {
    expect(ids(withVersion2("FieldType", "CHOICE"), 1)).toEqual([3, 4, 5]);
  });

  test("keeps a button whose newer question is switched off (D67)", () => {
    expect(ids(withVersion2("FieldType", "DATE"), 1)).toEqual([1, 3, 4, 5]);
  });

  test("leaves out a delivery button whose host question has a newer scope", () => {
    expect(ids(withVersion2("HostScope", "PEOPLE"), 1)).toEqual([1, 4, 5]);
  });

  test("leaves out a sign-in button with a newer host scope", () => {
    expect(ids(withVersion2("HostScope", "BOTH"), 1)).toEqual([3, 4, 5]);
  });

  test("leaves out a courier with a newer routing", () => {
    const config = buildKioskConfig(
      setup,
      1,
      withVersion2("CourierRouting", "RECIPIENT"),
    );
    const delivery = config.buttons.find((b) => b.type === "DELIVERY");
    expect(delivery?.couriers.map((c) => c.id)).toEqual([4]);
  });

  test("gives no icon for a newer one", () => {
    const config = buildKioskConfig(
      setup,
      1,
      withVersion2("IconPreset", "INFO"),
    );
    expect(config.buttons.filter((b) => "iconPreset" in b)).toEqual([]);
    expect(
      buildKioskConfig(setup, 2, withVersion2("IconPreset", "INFO")).buttons[0]
        ?.iconPreset,
    ).toBe("INFO");
  });

  test("gives the first version's defaults for a newer layout, theme or idle time", () => {
    let introduced = withVersion2("HomeLayout", "TEXT_LOGO");
    introduced = {
      ...introduced,
      ThemeMode: { ...introduced.ThemeMode, DARK: 2 },
    };
    introduced = {
      ...introduced,
      idleTimeoutSeconds: { ...introduced.idleTimeoutSeconds, 60: 2 },
    };
    const { site } = buildKioskConfig(setup, 1, introduced);
    expect([site.layout, site.themeMode, site.idleTimeoutSeconds]).toEqual([
      "LOGO_TEXT",
      "LIGHT",
      30,
    ]);
  });

  test("treats a value missing from the table as newer than any version", () => {
    const introduced: IntroducedIn = {
      ...introducedIn,
      ButtonType: { CHECK_IN: 1, DELIVERY: 1, SIGN_OUT: 1 },
    };
    expect(ids(introduced, 1)).toEqual([1, 3, 5]);
  });
});
