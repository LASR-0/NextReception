import {
  SITE_SETUP_FORMAT,
  type SetupButton,
  type SetupDepartment,
  SiteSetup,
} from "@nextreception/contract";
import { listButtons } from "./buttons.js";
import type { Database } from "./db.js";
import { getSite } from "./sites.js";

// A site's whole setup as a setup file (brief 2, F2; D43): its settings,
// its buttons with their questions, couriers and recipients, and its
// departments' contacts and hidden flags. People are written by email,
// departments by name, and everything in a fixed order, so the same setup
// always gives the same file.

// The email a person is known by: the dashboard's override, or HRT's rule.
export function emailOf(person: {
  emailOverride: string | null;
  derivedEmail: string;
}): string {
  return (person.emailOverride ?? person.derivedEmail).toLowerCase();
}

const ROLE_ORDER = { RECIPIENT: 0, FALLBACK: 1 } as const;

// The site's setup as it is in the tables. Only active departments are
// written, as only they can be set (E2, E3). The file is checked against
// its schema, so an export the import would refuse fails here instead.
export async function exportSiteSetup(
  db: Database,
  siteId: number,
): Promise<SiteSetup> {
  const site = await getSite(db, siteId);
  const { buttons } = await listButtons(db, siteId);
  const active = { department: { isActive: true } } as const;
  const contacts = await db.departmentContact.findMany({
    where: { siteId, ...active },
    select: { personId: true, department: { select: { name: true } } },
  });
  const hidden = await db.siteHiddenDepartment.findMany({
    where: { siteId, ...active },
    select: { department: { select: { name: true } } },
  });

  const personIds = new Set([
    ...buttons.flatMap((b) => b.recipients.map((r) => r.person.id)),
    ...contacts.map((c) => c.personId),
  ]);
  const people = await db.person.findMany({
    where: { id: { in: [...personIds] } },
    select: { id: true, emailOverride: true, derivedEmail: true },
  });
  const emails = new Map(people.map((person) => [person.id, emailOf(person)]));
  const email = (personId: number) => emails.get(personId) ?? "";
  const byText = (a: string, b: string) => a.localeCompare(b, "en-AU");

  const setupButtons = buttons.map((button): SetupButton => ({
    id: button.id,
    isActive: button.isActive,
    type: button.type,
    internalName: button.internalName,
    label: button.label,
    description: button.description,
    iconPreset: button.iconPreset,
    hostScope: button.hostScope,
    defaultVisitMinutes: button.defaultVisitMinutes,
    thanksHeader: button.thanksHeader,
    thanksBody: button.thanksBody,
    returningVisitors: button.returningVisitors,
    deliveryDirections: button.deliveryDirections,
    fields: button.fields.map((field) => ({
      id: field.id,
      type: field.type,
      title: field.title,
      placeholder: field.placeholder,
      required: field.required,
      ...(field.options === undefined ? {} : { options: field.options }),
    })),
    couriers: button.couriers.map(({ id, name, routing, isActive }) => ({
      id,
      name,
      routing,
      isActive,
    })),
    recipients: button.recipients
      .map(({ person, role }) => ({ email: email(person.id), role }))
      .sort(
        (a, b) =>
          ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || byText(a.email, b.email),
      ),
  }));

  const departments = new Map<string, SetupDepartment>();
  const department = (name: string) => {
    const known = departments.get(name);
    if (known !== undefined) return known;
    const made: SetupDepartment = { name, hidden: false, contacts: [] };
    departments.set(name, made);
    return made;
  };
  for (const row of hidden) department(row.department.name).hidden = true;
  for (const row of contacts) {
    department(row.department.name).contacts.push(email(row.personId));
  }
  for (const entry of departments.values()) entry.contacts.sort(byText);

  return SiteSetup.parse({
    format: SITE_SETUP_FORMAT,
    settings: {
      displayName: site.displayName,
      timezone: site.timezone,
      endOfDaySignOut: site.endOfDaySignOut,
      signOutReminderAt: site.signOutReminderAt,
      welcomeText: site.welcomeText,
      buttonScreenText: site.buttonScreenText,
      layout: site.layout,
      startButtonLabel: site.startButtonLabel,
      themeMode: site.themeMode,
      collectionNotice: site.collectionNotice,
      returningVisitorDays: site.returningVisitorDays,
      showSignOutButton: site.showSignOutButton,
      wakeEnabled: site.wakeEnabled,
      idleTimeoutSeconds: site.idleTimeoutSeconds,
      receptionPhone: site.receptionPhone,
    },
    buttons: setupButtons,
    departments: [...departments.values()].sort((a, b) =>
      byText(a.name, b.name),
    ),
  });
}
