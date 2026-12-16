import { z } from "zod";
import {
  type ButtonType,
  CourierRouting,
  FieldType,
  HomeLayout,
  HostScope,
  IconPreset,
  ThemeMode,
} from "./kiosk-enums.js";
import { integerChoice } from "./shared.js";

// KioskConfig: what a site's kiosk needs to run, in the shape the iPad
// receives it (brief 2, B4). The home screen, the active buttons in order
// with their questions and active couriers, and the departments a visitor
// can pick. Nothing the kiosk mustn't see: no internal names, recipients or
// email addresses. Responses go through their schema, which drops any field
// not listed here, so none of those can be sent by mistake.
//
// Objects aren't strict (no `additionalProperties: false`), so a kiosk app
// can read a configuration with fields added after it was built. Buttons
// and fields are joined by their `type` (D56): the Swift client gets an
// enum with a case for each.

// The newest configuration version this API builds. A kiosk asks for the
// version it reads, and gets a configuration without anything newer (D57).
export const KIOSK_CONFIG_VERSION = 1;

// The version that introduced each value the kiosk sees (D57). A kiosk app
// can't read a value it doesn't know: the whole configuration would fail.
// So a configuration built for an older version leaves out a button of a
// newer type or with a field of a newer type, and a newer icon preset
// becomes none. Add a value here with KIOSK_CONFIG_VERSION + 1, and raise
// KIOSK_CONFIG_VERSION, when it's added to an enum below; a test finds any
// value without one.
export const introducedIn = {
  ButtonType: { CHECK_IN: 1, NOTIFY: 1, DELIVERY: 1, SIGN_OUT: 1 },
  FieldType: {
    FULL_NAME: 1,
    COMPANY: 1,
    EMAIL: 1,
    PHONE: 1,
    PHOTO: 1,
    HOST: 1,
    COURIER: 1,
    TEXT: 1,
    YES_NO: 1,
    CHOICE: 1,
    NUMBER: 1,
    DATE: 1,
  },
  HostScope: { PEOPLE: 1, DEPARTMENTS: 1, BOTH: 1 },
  HomeLayout: { LOGO: 1, TEXT: 1, LOGO_TEXT: 1, TEXT_LOGO: 1, EMPTY: 1 },
  ThemeMode: { LIGHT: 1, DARK: 1 },
  CourierRouting: { DISPATCH: 1, RECIPIENT: 1 },
  IconPreset: {
    BRIEFCASE: 1,
    PEOPLE: 1,
    PACKAGE: 1,
    INFO: 1,
    SIGN_OUT: 1,
    PERSON: 1,
    TOOLS: 1,
    CALENDAR: 1,
    QUESTION: 1,
    ID_BADGE: 1,
  },
  // An integer enum in the Swift client, so a new choice is a new value too.
  idleTimeoutSeconds: { 30: 1, 60: 1, 120: 1 },
} as const satisfies {
  ButtonType: Record<ButtonType, number>;
  FieldType: Record<FieldType, number>;
  HostScope: Record<HostScope, number>;
  HomeLayout: Record<HomeLayout, number>;
  ThemeMode: Record<ThemeMode, number>;
  CourierRouting: Record<CourierRouting, number>;
  IconPreset: Record<IconPreset, number>;
  idleTimeoutSeconds: Record<number, number>;
};

export const IDLE_TIMEOUT_SECONDS = [30, 60, 120] as const;

// The site's home screen and what the kiosk does around it.
export const KioskSite = z
  .object({
    displayName: z.string(),
    // For the date and time on the home screen.
    timezone: z.string(),
    layout: HomeLayout,
    logoUrl: z
      .string()
      .startsWith("/")
      .nullable()
      .describe(
        "Where to fetch the organisation's logo, on this server; null when none is set",
      ),
    welcomeText: z.string(),
    buttonScreenText: z.string(),
    startButtonLabel: z.string(),
    themeMode: ThemeMode,
    collectionNotice: z
      .string()
      .describe("The privacy collection notice shown before signing in"),
    showSignOutButton: z
      .boolean()
      .describe('Whether the home screen shows "Leaving? Sign out"'),
    wakeEnabled: z
      .boolean()
      .describe("Whether to wake the screen when someone walks up"),
    idleTimeoutSeconds: integerChoice(IDLE_TIMEOUT_SECONDS).describe(
      "Back to the home screen after this long with no face in view",
    ),
    receptionPhone: z
      .string()
      .nullable()
      .describe("Shown when the kiosk is offline; null when none is set"),
  })
  .meta({ id: "KioskSite" });
export type KioskSite = z.infer<typeof KioskSite>;

const fieldBase = {
  id: z.number().int(),
  // The question.
  title: z.string(),
  placeholder: z.string().nullable(),
  required: z.boolean(),
};

export const KioskSimpleField = z
  .object({
    type: FieldType.exclude(["CHOICE"]),
    ...fieldBase,
  })
  .meta({ id: "KioskSimpleField" });

export const KioskChoiceField = z
  .object({
    type: z.literal("CHOICE"),
    ...fieldBase,
    options: z.array(z.string()).describe("The answers to pick from"),
  })
  .meta({ id: "KioskChoiceField" });

// One question, asked on its own screen, in the button's order.
export const KioskField = z
  .discriminatedUnion("type", [KioskSimpleField, KioskChoiceField])
  .meta({ id: "KioskField" });
export type KioskField = z.infer<typeof KioskField>;

export const KioskCourier = z
  .object({
    id: z.number().int(),
    name: z.string(),
    routing: CourierRouting,
    logoUrl: z
      .string()
      .startsWith("/")
      .nullable()
      .describe(
        "Where to fetch the courier's logo, on this server; null when it has none. An image never changes: a new logo has a new address",
      ),
  })
  .meta({ id: "KioskCourier" });
export type KioskCourier = z.infer<typeof KioskCourier>;

const buttonBase = {
  id: z.number().int(),
  label: z.string(),
  // Required on every button but SIGN_OUT (D60).
  description: z.string(),
  // Left out for no icon, or one newer than the version asked for. Not
  // described here: a description would copy IconPreset into each button
  // instead of referring to it.
  iconPreset: IconPreset.optional(),
  thanksHeader: z.string(),
  thanksBody: z.string(),
};

const asksQuestions = {
  // With it on, email is the first question and a known visitor's details
  // are filled in.
  returningVisitors: z.boolean(),
  fields: z.array(KioskField),
};

export const KioskCheckInButton = z
  .object({
    type: z.literal("CHECK_IN"),
    ...buttonBase,
    ...asksQuestions,
    hostScope: HostScope,
  })
  .meta({ id: "KioskCheckInButton" });

export const KioskNotifyButton = z
  .object({
    type: z.literal("NOTIFY"),
    ...buttonBase,
    ...asksQuestions,
  })
  .meta({ id: "KioskNotifyButton" });

export const KioskDeliveryButton = z
  .object({
    type: z.literal("DELIVERY"),
    ...buttonBase,
    ...asksQuestions,
    couriers: z.array(KioskCourier).describe("The active couriers, in order"),
    // Who the HOST question searches, when the button has one: asked only
    // after a courier that goes to the person picked (D66). Not described
    // here, as for iconPreset.
    hostScope: HostScope.optional(),
    deliveryDirections: z
      .string()
      .nullable()
      .describe("Shown to drivers before anyone is told; null when none"),
    directionsPhotoUrl: z
      .string()
      .startsWith("/")
      .nullable()
      .describe(
        "Where to fetch the photo shown with the directions, on this server; null when there's none",
      ),
  })
  .meta({ id: "KioskDeliveryButton" });

export const KioskSignOutButton = z
  .object({
    type: z.literal("SIGN_OUT"),
    ...buttonBase,
    description: z.string().nullable(),
  })
  .meta({ id: "KioskSignOutButton" });

export const KioskButton = z
  .discriminatedUnion("type", [
    KioskCheckInButton,
    KioskNotifyButton,
    KioskDeliveryButton,
    KioskSignOutButton,
  ])
  .meta({ id: "KioskButton" });
export type KioskButton = z.infer<typeof KioskButton>;

// A department a visitor can pick, unless the site hides it (D48).
export const KioskDepartment = z
  .object({
    id: z.number().int(),
    name: z.string(),
  })
  .meta({ id: "KioskDepartment" });
export type KioskDepartment = z.infer<typeof KioskDepartment>;

// The colours an organisation's theme may change over Primer's (D108):
// the accent and the primary button, each one of Primer's colour tokens
// by name, as `ORGANISATION_THEME_FILE` gives them.
export const THEME_COLOURS = [
  "fgColor-accent",
  "bgColor-accent-emphasis",
  "bgColor-accent-muted",
  "borderColor-accent-emphasis",
  "button-primary-bgColor-rest",
  "button-primary-bgColor-hover",
  "button-primary-bgColor-active",
  "button-primary-bgColor-disabled",
] as const;
export type ThemeColour = (typeof THEME_COLOURS)[number];

// A colour in hex: #rgb, #rgba, #rrggbb or #rrggbbaa.
export const HexColour = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);

export const KioskThemeColours = z
  .partialRecord(z.enum(THEME_COLOURS), HexColour)
  .meta({
    id: "KioskThemeColours",
    description:
      "Primer's colour tokens the organisation changes, by name, each in hex; any not given stays Primer's",
  });
export type KioskThemeColours = z.infer<typeof KioskThemeColours>;

export const KioskTheme = z
  .object({ light: KioskThemeColours, dark: KioskThemeColours })
  .meta({
    id: "KioskTheme",
    description:
      "The organisation's colours over Primer's, for the light and dark themes, the same as the dashboard's (D120); both empty for Primer's own",
  });
export type KioskTheme = z.infer<typeof KioskTheme>;

// No organisation theme: Primer's own colours.
export const NO_KIOSK_THEME: KioskTheme = { light: {}, dark: {} };

export const KioskConfig = z
  .object({
    version: z
      .number()
      .int()
      .min(1)
      .describe("The configuration version this was built for (D57)"),
    site: KioskSite,
    buttons: z
      .array(KioskButton)
      .describe("The site's active buttons, in order"),
    departments: z
      .array(KioskDepartment)
      .describe("The departments a visitor can pick, by name"),
    theme: KioskTheme,
  })
  .meta({ id: "KioskConfig" });
export type KioskConfig = z.infer<typeof KioskConfig>;

// GET /api/sites/:id/kiosk-config?version=: an admin's preview of what a
// kiosk reading this version would get (D57). Without a version, the
// newest.
// The header in which a kiosk sends the configuration version it reads
// (D57), on every kiosk request whose answer depends on it.
export const KIOSK_CONFIG_VERSION_HEADER = "Kiosk-Config-Version";

// The header's value: a whole number from 1 to KIOSK_CONFIG_VERSION.
export const KioskConfigVersion = z
  .string()
  .regex(/^[1-9]\d{0,3}$/)
  .transform(Number)
  .pipe(z.number().int().max(KIOSK_CONFIG_VERSION))
  .meta({
    description: `The configuration version the app reads, from 1 to ${String(KIOSK_CONFIG_VERSION)}`,
    example: String(KIOSK_CONFIG_VERSION),
  });

export const KioskConfigQuery = z.strictObject({
  version: z.coerce
    .number()
    .int()
    .min(1)
    .max(KIOSK_CONFIG_VERSION)
    .optional()
    .describe(
      "The configuration version a kiosk reads; the newest if left out",
    ),
  source: z
    .enum(["current", "published"])
    .optional()
    .describe(
      "current (the default): the setup as it is now; published: what the kiosk shows (D59)",
    ),
});
export type KioskConfigQuery = z.infer<typeof KioskConfigQuery>;
