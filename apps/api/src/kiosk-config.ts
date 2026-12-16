import {
  type Button,
  introducedIn,
  type KioskButton,
  type KioskConfig,
  type KioskField,
  type KioskTheme,
  NO_KIOSK_THEME,
  type Site,
} from "@nextreception/contract";

// Building a site's KioskConfig (brief 2, F1): what its kiosk shows, for
// the configuration version the kiosk reads (D57). A pure function of the
// setup, so the same code builds it from the tables (the admin's preview)
// and, with F5, from the published snapshot (D59).

// When each value the kiosk sees was introduced: the contract's table, or a
// stand-in in tests. A value missing from it counts as newer than any
// version.
export type IntroducedIn = {
  [Table in keyof typeof introducedIn]: Readonly<
    Partial<Record<string | number, number>>
  >;
};

// What the kiosk shows of the organisation, the same at every site: its
// logo (ORGANISATION_LOGO_FILE, D44) and its colours
// (ORGANISATION_THEME_FILE, D120).
export interface KioskOrganisation {
  logoUrl: string | null;
  theme: KioskTheme;
}

// For a configuration only read for its rules (a sign-in's checks, the
// host search), where neither is shown.
export const NOT_SHOWN: KioskOrganisation = {
  logoUrl: null,
  theme: NO_KIOSK_THEME,
};

export interface KioskSetup {
  site: Pick<
    Site,
    | "displayName"
    | "timezone"
    | "layout"
    | "welcomeText"
    | "buttonScreenText"
    | "startButtonLabel"
    | "themeMode"
    | "collectionNotice"
    | "showSignOutButton"
    | "wakeEnabled"
    | "idleTimeoutSeconds"
    | "receptionPhone"
  >;
  organisation: KioskOrganisation;
  // Where the reader fetches an uploaded image: the kiosk by its own route,
  // an admin's preview by the dashboard's.
  imageUrl: (id: number) => string;
  // In the site's order, active or not.
  buttons: readonly Pick<
    Button,
    | "id"
    | "type"
    | "label"
    | "description"
    | "iconPreset"
    | "isActive"
    | "hostScope"
    | "thanksHeader"
    | "thanksBody"
    | "returningVisitors"
    | "deliveryDirections"
    | "directionsImageId"
    | "fields"
    | "couriers"
  >[];
  // HRT's active departments, and whether the site hides each (D48).
  departments: readonly { id: number; name: string; hidden: boolean }[];
}

type SetupButton = KioskSetup["buttons"][number];

// The configuration a kiosk reading `version` can show. Left out: inactive
// buttons, questions and couriers, hidden departments, and anything newer than the
// version: a button of a newer type, with a newer question type or host
// scope, and a courier with a newer routing. A newer icon becomes none, and
// a newer home layout, theme or idle time becomes the first version's
// default.
export function buildKioskConfig(
  setup: KioskSetup,
  version: number,
  introduced: IntroducedIn = introducedIn,
): KioskConfig {
  const known = (table: keyof IntroducedIn, value: string | number) =>
    (introduced[table][value] ?? Infinity) <= version;
  const { site } = setup;

  const buttons = setup.buttons.flatMap((button): KioskButton[] => {
    if (!button.isActive || !known("ButtonType", button.type)) return [];
    // Only the questions that are on are asked, or need knowing (D67).
    const fields = button.fields.filter((field) => field.isActive);
    if (fields.some((field) => !known("FieldType", field.type))) return [];
    const kioskButton = toKioskButton(
      { ...button, fields },
      {
        iconKnown: (icon) => known("IconPreset", icon),
        hostScopeKnown: (scope) => known("HostScope", scope),
        routingKnown: (routing) => known("CourierRouting", routing),
        imageUrl: setup.imageUrl,
      },
    );
    return kioskButton === null ? [] : [kioskButton];
  });

  return {
    version,
    site: {
      displayName: site.displayName,
      timezone: site.timezone,
      layout: known("HomeLayout", site.layout) ? site.layout : "LOGO_TEXT",
      logoUrl: setup.organisation.logoUrl,
      welcomeText: site.welcomeText,
      buttonScreenText: site.buttonScreenText,
      startButtonLabel: site.startButtonLabel,
      themeMode: known("ThemeMode", site.themeMode) ? site.themeMode : "LIGHT",
      collectionNotice: site.collectionNotice,
      showSignOutButton: site.showSignOutButton,
      wakeEnabled: site.wakeEnabled,
      idleTimeoutSeconds: known("idleTimeoutSeconds", site.idleTimeoutSeconds)
        ? site.idleTimeoutSeconds
        : 30,
      receptionPhone: site.receptionPhone,
    },
    buttons,
    departments: setup.departments
      .filter((department) => !department.hidden)
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "en-AU") || a.id - b.id),
    theme: setup.organisation.theme,
  };
}

interface Known {
  iconKnown: (icon: string) => boolean;
  hostScopeKnown: (scope: string) => boolean;
  routingKnown: (routing: string) => boolean;
  imageUrl: (id: number) => string;
}

// One active button as the kiosk sees it, or null if it can't show it.
function toKioskButton(
  button: SetupButton,
  { iconKnown, hostScopeKnown, routingKnown, imageUrl }: Known,
): KioskButton | null {
  const base = {
    id: button.id,
    label: button.label,
    // Every button but SIGN_OUT has one (D60).
    description: button.description ?? "",
    ...(button.iconPreset !== null && iconKnown(button.iconPreset)
      ? { iconPreset: button.iconPreset }
      : {}),
    thanksHeader: button.thanksHeader,
    thanksBody: button.thanksBody,
  };
  const asks = {
    returningVisitors: button.returningVisitors,
    fields: button.fields.map((field): KioskField =>
      field.type === "CHOICE"
        ? {
            type: "CHOICE",
            id: field.id,
            title: field.title,
            placeholder: field.placeholder,
            required: field.required,
            options: field.options ?? [],
          }
        : {
            type: field.type,
            id: field.id,
            title: field.title,
            placeholder: field.placeholder,
            required: field.required,
          },
    ),
  };

  switch (button.type) {
    case "CHECK_IN":
      // Every CHECK_IN button has a host scope (D1's rules).
      if (button.hostScope === null || !hostScopeKnown(button.hostScope)) {
        return null;
      }
      return {
        type: "CHECK_IN",
        ...base,
        ...asks,
        hostScope: button.hostScope,
      };
    case "NOTIFY":
      return { type: "NOTIFY", ...base, ...asks };
    case "DELIVERY": {
      // A HOST question, for couriers going to the person picked, needs a
      // scope the kiosk knows (D66, D57).
      const asksForHost = button.fields.some((field) => field.type === "HOST");
      if (
        asksForHost &&
        (button.hostScope === null || !hostScopeKnown(button.hostScope))
      ) {
        return null;
      }
      return {
        type: "DELIVERY",
        ...base,
        ...asks,
        couriers: button.couriers
          .filter(
            (courier) => courier.isActive && routingKnown(courier.routing),
          )
          .map(({ id, name, routing, logoImageId }) => ({
            id,
            name,
            routing,
            logoUrl: logoImageId === null ? null : imageUrl(logoImageId),
          })),
        deliveryDirections: button.deliveryDirections,
        directionsPhotoUrl:
          button.directionsImageId === null
            ? null
            : imageUrl(button.directionsImageId),
        ...(asksForHost && button.hostScope !== null
          ? { hostScope: button.hostScope }
          : {}),
      };
    }
    case "SIGN_OUT":
      return {
        type: "SIGN_OUT",
        ...base,
        description: button.description,
      };
  }
}
