import { describe, expect, test } from "vitest";
import {
  introducedIn,
  KIOSK_CONFIG_VERSION,
  KioskConfig,
  KioskTheme,
} from "./index.js";
import { buildOpenApiDocument } from "./openapi.js";

// Brief 2's B4: the kiosk's configuration (D56) and the version each value
// it can hold was introduced in (D57). Every name here is invented.

const config = {
  version: 1,
  site: {
    displayName: "Example North",
    timezone: "Australia/Brisbane",
    layout: "LOGO_TEXT",
    logoUrl: "/api/organisation/logo?v=abc",
    welcomeText: "Welcome",
    buttonScreenText: "What brings you in today?",
    startButtonLabel: "Tap to sign in",
    themeMode: "LIGHT",
    collectionNotice: "We collect your name to keep the site safe.",
    showSignOutButton: true,
    wakeEnabled: true,
    idleTimeoutSeconds: 30,
    receptionPhone: null,
  },
  buttons: [
    {
      type: "CHECK_IN",
      id: 1,
      label: "Visiting someone",
      description: "Find the person or team you're seeing",
      iconPreset: "PEOPLE",
      thanksHeader: "Thanks",
      thanksBody: "Please take a seat.",
      returningVisitors: true,
      fields: [
        {
          type: "EMAIL",
          id: 10,
          title: "What's your email?",
          placeholder: null,
          required: true,
        },
        {
          type: "FULL_NAME",
          id: 11,
          title: "What's your full name?",
          placeholder: "e.g. Sam Example",
          required: true,
        },
        {
          type: "HOST",
          id: 12,
          title: "Who are you here to see?",
          placeholder: null,
          required: true,
        },
        {
          type: "CHOICE",
          id: 13,
          title: "Have you been inducted?",
          placeholder: null,
          required: true,
          options: ["Yes", "No"],
        },
      ],
      hostScope: "BOTH",
    },
    {
      type: "NOTIFY",
      id: 2,
      label: "I need help",
      description: "Not sure who to see",
      thanksHeader: "Thanks",
      thanksBody: "Someone will be with you soon.",
      returningVisitors: false,
      fields: [
        {
          type: "FULL_NAME",
          id: 20,
          title: "What's your full name?",
          placeholder: null,
          required: true,
        },
      ],
    },
    {
      type: "DELIVERY",
      id: 3,
      label: "A delivery",
      description: "Dropping off a parcel",
      iconPreset: "PACKAGE",
      thanksHeader: "Thanks",
      thanksBody: "We've let them know.",
      returningVisitors: false,
      fields: [
        {
          type: "FULL_NAME",
          id: 30,
          title: "What's your name?",
          placeholder: null,
          required: true,
        },
        {
          type: "COURIER",
          id: 31,
          title: "Who are you delivering for?",
          placeholder: null,
          required: true,
        },
      ],
      couriers: [
        {
          id: 1,
          name: "Example Freight",
          routing: "DISPATCH",
          logoUrl: "/api/kiosk/images/7",
        },
        { id: 2, name: "Example Food", routing: "RECIPIENT", logoUrl: null },
      ],
      deliveryDirections: "Drive round to the back.",
      directionsPhotoUrl: "/api/kiosk/images/8",
    },
    {
      type: "SIGN_OUT",
      id: 4,
      label: "Sign out",
      description: null,
      iconPreset: "SIGN_OUT",
      thanksHeader: "Goodbye",
      thanksBody: "Thanks for visiting.",
    },
  ],
  departments: [
    { id: 1, name: "Workshop" },
    { id: 2, name: "Service" },
  ],
  theme: {
    light: { "fgColor-accent": "#7a3e9d" },
    dark: { "fgColor-accent": "#C08EE0", "bgColor-accent-muted": "#7a3e9d33" },
  },
};

describe("KioskConfig", () => {
  test("holds a whole site: each kind of button, field and courier", () => {
    expect(KioskConfig.parse(config)).toEqual(config);
  });

  test("drops what the kiosk mustn't see, so it's never sent", () => {
    const [checkIn, notify] = config.buttons;
    const leaky = {
      ...config,
      buttons: [
        { ...checkIn, internalName: "Visitor (front desk)" },
        {
          ...notify,
          recipients: [
            {
              kind: "PERSON",
              email: "sam.example@example.org",
              role: "RECIPIENT",
            },
          ],
        },
      ],
      departments: [
        { id: 1, name: "Workshop", contacts: ["sam.example@example.org"] },
      ],
    };
    const sent = JSON.stringify(KioskConfig.parse(leaky));
    expect(sent).not.toMatch(/internalName|recipients|contacts|@/);
  });

  test("refuses a button the kiosk can't run", () => {
    const [checkIn, , delivery] = config.buttons;
    const withButton = (button: object) => ({ ...config, buttons: [button] });
    for (const button of [
      { ...checkIn, type: "TELEPORT" },
      { ...checkIn, hostScope: undefined },
      { ...checkIn, description: null },
      { ...delivery, couriers: undefined },
    ]) {
      expect(KioskConfig.safeParse(withButton(button)).success).toBe(false);
    }
  });

  test("refuses a choice without its options, and an idle time not offered", () => {
    const [checkIn] = config.buttons;
    const choice = {
      type: "CHOICE",
      id: 13,
      title: "Have you been inducted?",
      placeholder: null,
      required: true,
    };
    expect(
      KioskConfig.safeParse({
        ...config,
        buttons: [{ ...checkIn, fields: [choice] }],
      }).success,
    ).toBe(false);
    expect(
      KioskConfig.safeParse({
        ...config,
        site: { ...config.site, idleTimeoutSeconds: 45 },
      }).success,
    ).toBe(false);
  });
});

// The schemas KioskConfig is made of, as the Swift client sees them.
type Json = Record<string, unknown>;
const schemas = (buildOpenApiDocument().components?.schemas ?? {}) as Record<
  string,
  Json
>;
const refName = (ref: unknown) =>
  typeof ref === "string" ? ref.replace("#/components/schemas/", "") : null;

// Which version list holds each union's discriminator values.
const unionValues: Record<string, keyof typeof introducedIn> = {
  KioskButton: "ButtonType",
  KioskField: "FieldType",
};

// Every enum the kiosk can be sent: [where, its values, the version list
// that should hold exactly those values].
function enumsInKioskConfig(): [string, string[], string][] {
  const found: [string, string[], string][] = [];
  const seen = new Set<string>();
  const visitNamed = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const schema = schemas[name];
    if (schema === undefined) throw new Error(`No schema ${name}`);
    if (Array.isArray(schema.enum)) {
      found.push([name, schema.enum.map(String), name]);
    }
    const discriminator = schema.discriminator as
      { propertyName: string; mapping: Record<string, string> } | undefined;
    if (discriminator !== undefined) {
      found.push([
        `${name}'s ${discriminator.propertyName}`,
        Object.keys(discriminator.mapping),
        unionValues[name] ?? `a version list for ${name}'s values`,
      ]);
    }
    visit(schema, name);
  };
  // Inline enums are named by their property; a `type` in a union's member
  // is covered by the union's discriminator.
  const visit = (schema: Json, where: string) => {
    const named = refName(schema.$ref);
    if (named !== null) {
      visitNamed(named);
      return;
    }
    for (const member of [
      ...((schema.oneOf as Json[] | undefined) ?? []),
      ...((schema.anyOf as Json[] | undefined) ?? []),
      ...((schema.allOf as Json[] | undefined) ?? []),
    ]) {
      visit(member, where);
    }
    if (schema.items !== undefined) visit(schema.items as Json, where);
    const properties = (schema.properties ?? {}) as Record<string, Json>;
    for (const [property, value] of Object.entries(properties)) {
      if (
        Array.isArray(value.enum) &&
        !(property === "type" && isUnionMember(where))
      ) {
        found.push([`${where}.${property}`, value.enum.map(String), property]);
      }
      visit(value, `${where}.${property}`);
    }
  };
  visitNamed("KioskConfig");
  return found;
}

const unionMembers = new Set(
  Object.values(schemas).flatMap((schema) =>
    schema.discriminator === undefined
      ? []
      : ((schema.oneOf as Json[] | undefined) ?? []).map((member) =>
          refName(member.$ref),
        ),
  ),
);
const isUnionMember = (name: string) => unionMembers.has(name);

describe("the version list (D57)", () => {
  const enums = enumsInKioskConfig();

  test("finds the enums the kiosk can be sent", () => {
    expect(enums.map(([where]) => where).sort()).toEqual([
      "CourierRouting",
      "HomeLayout",
      "HostScope",
      "IconPreset",
      "KioskButton's type",
      "KioskField's type",
      "KioskSite.idleTimeoutSeconds",
      "ThemeMode",
    ]);
  });

  test.each(enums)(
    "gives every value of %s a version",
    (_where, values, list) => {
      const lists: Partial<Record<string, Record<string, number>>> =
        introducedIn;
      const versions = lists[list];
      expect(versions, `introducedIn.${list}`).toBeDefined();
      expect(Object.keys(versions ?? {}).sort()).toEqual([...values].sort());
    },
  );

  test("every version is one this API builds", () => {
    for (const versions of Object.values(introducedIn)) {
      for (const version of Object.values(versions)) {
        expect(Number.isInteger(version)).toBe(true);
        expect(version).toBeGreaterThanOrEqual(1);
        expect(version).toBeLessThanOrEqual(KIOSK_CONFIG_VERSION);
      }
    }
  });

  test("has no property for an internal name, recipient or email", () => {
    // What the kiosk is given. What it sends is what the visitor typed, as
    // the email a returning visitor is looked up by.
    const properties = Object.entries(schemas)
      .filter(([name]) => name.startsWith("Kiosk") && !name.endsWith("Request"))
      .flatMap(([, schema]) => Object.keys(schema.properties ?? {}));
    expect(properties).toContain("label");
    expect(
      properties.filter((p) => /internal|recipient|email|contact/i.test(p)),
    ).toEqual([]);
  });
});

describe("KioskTheme (D120)", () => {
  test("takes Primer's colour tokens it may change, each in hex", () => {
    expect(
      KioskTheme.safeParse({ light: {}, dark: { "fgColor-accent": "#abc" } })
        .success,
    ).toBe(true);
  });

  test.each([
    ["a colour that isn't hex", { "fgColor-accent": "purple" }],
    ["hex without its #", { "fgColor-accent": "7a3e9d" }],
    ["five digits", { "fgColor-accent": "#7a3e9" }],
  ])("refuses %s", (_, light) => {
    expect(KioskTheme.safeParse({ light, dark: {} }).success).toBe(false);
  });
});
