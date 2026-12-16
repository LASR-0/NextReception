import type { KioskConfig, Site } from "@nextreception/contract";

// A site with every setting, for the dashboard's tests. Every site,
// location and wording is invented.

export function aSite(fields: Partial<Site> = {}): Site {
  return {
    id: 1,
    location: {
      id: 10,
      name: "North",
      state: "QLD",
      timezone: "Australia/Brisbane",
      isActive: true,
    },
    displayName: "Example North",
    timezone: "Australia/Brisbane",
    endOfDaySignOut: "18:00",
    signOutReminderAt: "16:30",
    workdayEndsAt: null,
    welcomeText: "Welcome to Example North",
    buttonScreenText: "What brings you in today?",
    layout: "LOGO_TEXT",
    startButtonLabel: "Tap to sign in",
    themeMode: "LIGHT",
    collectionNotice: "We keep your name and photo to keep the site safe.",
    returningVisitorDays: 30,
    showSignOutButton: true,
    wakeEnabled: true,
    idleTimeoutSeconds: 30,
    receptionPhone: null,
    publishedAt: "2026-12-13T23:05:00Z",
    publishedBy: "alex.example@example.org",
    hasUnpublishedChanges: false,
    ...fields,
  };
}

// The kiosk's configuration from a site, as the preview fetches it.
export const previewOf = (site: Site): KioskConfig => ({
  version: 1,
  site: {
    displayName: site.displayName,
    timezone: site.timezone,
    layout: site.layout,
    logoUrl: "/api/organisation/logo?v=1",
    welcomeText: site.welcomeText,
    buttonScreenText: site.buttonScreenText,
    startButtonLabel: site.startButtonLabel,
    themeMode: site.themeMode,
    collectionNotice: site.collectionNotice,
    showSignOutButton: site.showSignOutButton,
    wakeEnabled: site.wakeEnabled,
    idleTimeoutSeconds: site.idleTimeoutSeconds,
    receptionPhone: site.receptionPhone,
  },
  buttons: [],
  departments: [],
  theme: { light: {}, dark: {} },
});
