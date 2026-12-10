import { z } from "zod";

// The configuration's enums, matching the database's (apps/api's
// schema.prisma; a test there keeps the two the same). Each is a named
// schema, so the Swift client gets one enum for each. A kiosk app older than
// the API may not know a value: KioskConfig leaves out what the app can't
// show (D57).

// How a site's kiosk home screen arranges the logo and the welcome text.
export const HomeLayout = z
  .enum(["LOGO", "TEXT", "LOGO_TEXT", "TEXT_LOGO", "EMPTY"])
  .meta({ id: "HomeLayout" });
export type HomeLayout = z.infer<typeof HomeLayout>;

// The kiosk's theme; its colours come from the design tokens (D47).
export const ThemeMode = z.enum(["LIGHT", "DARK"]).meta({ id: "ThemeMode" });
export type ThemeMode = z.infer<typeof ThemeMode>;

// What a visitor is here for: CHECK_IN, to see a person or department they
// pick; NOTIFY, to tell the button's recipients; DELIVERY, for couriers;
// SIGN_OUT, to leave.
export const ButtonType = z
  .enum(["CHECK_IN", "NOTIFY", "DELIVERY", "SIGN_OUT"])
  .meta({ id: "ButtonType" });
export type ButtonType = z.infer<typeof ButtonType>;

// Who a HOST question searches: on CHECK_IN buttons, and DELIVERY buttons
// that ask it (D66).
export const HostScope = z
  .enum(["PEOPLE", "DEPARTMENTS", "BOTH"])
  .meta({ id: "HostScope" });
export type HostScope = z.infer<typeof HostScope>;

// The kinds of question a button can ask.
export const FieldType = z
  .enum([
    "FULL_NAME",
    "COMPANY",
    "EMAIL",
    "PHONE",
    "PHOTO",
    "HOST",
    "COURIER",
    "TEXT",
    "YES_NO",
    "CHOICE",
    "NUMBER",
    "DATE",
  ])
  .meta({ id: "FieldType" });
export type FieldType = z.infer<typeof FieldType>;

// How a person is on a button's list: RECIPIENT, always told; FALLBACK, told
// when a host's backup chain runs out.
export const RecipientRole = z
  .enum(["RECIPIENT", "FALLBACK"])
  .meta({ id: "RecipientRole" });
export type RecipientRole = z.infer<typeof RecipientRole>;

// What a recipient on a button's list is (D85): PERSON, one person picked by
// name; DEPARTMENT_MANAGERS, a department's HRT managers based at the
// button's site, all of them (D86); JOB_TITLE, everyone active at the
// button's site with that HRT job title.
export const RecipientKind = z
  .enum(["PERSON", "DEPARTMENT_MANAGERS", "JOB_TITLE"])
  .meta({ id: "RecipientKind" });
export type RecipientKind = z.infer<typeof RecipientKind>;

// Who a delivery is for, by courier: DISPATCH, the button's recipients;
// RECIPIENT, the person or department the driver picks (D66).
export const CourierRouting = z
  .enum(["DISPATCH", "RECIPIENT"])
  .meta({ id: "CourierRouting" });
export type CourierRouting = z.infer<typeof CourierRouting>;

// The icons a button can show (D58). Each names the same picture twice: an
// Octicon for the dashboard's preview (@primer/octicons-react, checked by a
// test in the dashboard) and an SF Symbol for the iPad. More can be added at
// any time; a kiosk app that doesn't know one shows no icon (D57).
export const IconPreset = z
  .enum([
    "BRIEFCASE",
    "PEOPLE",
    "PACKAGE",
    "INFO",
    "SIGN_OUT",
    "PERSON",
    "TOOLS",
    "CALENDAR",
    "QUESTION",
    "ID_BADGE",
  ])
  .meta({ id: "IconPreset" });
export type IconPreset = z.infer<typeof IconPreset>;

export interface IconPicture {
  // The Octicon's name, as in its documentation, e.g. "sign-out".
  octicon: string;
  // The SF Symbol's name, e.g. "info.circle.fill".
  sfSymbol: string;
}

// The SF Symbol names follow Apple's naming, as Luke accepted them on 9 Dec
// (D58); the kiosk app (brief 6) shows each, which checks the names.
export const iconPictures = {
  BRIEFCASE: { octicon: "briefcase", sfSymbol: "briefcase.fill" },
  PEOPLE: { octicon: "people", sfSymbol: "person.2.fill" },
  PACKAGE: { octicon: "package", sfSymbol: "shippingbox.fill" },
  INFO: { octicon: "info", sfSymbol: "info.circle.fill" },
  SIGN_OUT: {
    octicon: "sign-out",
    sfSymbol: "rectangle.portrait.and.arrow.right",
  },
  PERSON: { octicon: "person", sfSymbol: "person.fill" },
  TOOLS: { octicon: "tools", sfSymbol: "wrench.and.screwdriver.fill" },
  CALENDAR: { octicon: "calendar", sfSymbol: "calendar" },
  QUESTION: { octicon: "question", sfSymbol: "questionmark.circle.fill" },
  ID_BADGE: { octicon: "id-badge", sfSymbol: "person.text.rectangle.fill" },
} as const satisfies Record<IconPreset, IconPicture>;
