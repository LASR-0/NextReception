import {
  SITE_SETUP_FORMAT,
  type SaveButtonRequest,
  type SetupButton,
  type SetupDepartment,
  SiteSetup,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import { buttonColumns, listButtons, writeLists } from "./buttons.js";
import type { Database, DatabaseClient } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";
import { type Problem, refusal } from "./parse-body.js";
import { HttpError } from "./errors.js";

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
  db: DatabaseClient,
  siteId: number,
): Promise<SiteSetup> {
  // The row itself, not getSite, which compares the site with its
  // published setup by exporting it.
  const site = await db.site.findUnique({ where: { id: siteId } });
  if (site === null) {
    throw new HttpError("not_found", "There's no site with that id.");
  }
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
      isActive: field.isActive,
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
      workdayEndsAt: site.workdayEndsAt,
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

export interface ImportResult {
  // What the file changes, a line each; none when it matches the site.
  changes: string[];
  // Whether the changes were saved: only with apply, and only if any.
  saved: boolean;
}

// Thrown to roll back a dry run, or an import that changes nothing.
class Rollback extends Error {}

// Replaces a site's setup with a setup file's (brief 2, F3; D43): its
// settings, its buttons (those in the file with an id are kept and
// updated, those without are new, the rest are deleted, D54), and its
// departments' contacts and hidden flags. All in one transaction, with one
// audit event; any problem refuses the whole file, naming each. Without
// `apply`, a dry run: the same work, rolled back, giving what would
// change. People are found by email and departments by name; someone HRT
// has made inactive is only kept where already listed (as D2 and E2).
export async function importSiteSetup(
  db: Database,
  siteId: number,
  setup: SiteSetup,
  actor: string,
  { apply }: { apply: boolean },
): Promise<ImportResult> {
  let result: ImportResult = { changes: [], saved: false };
  try {
    await db.$transaction(async (tx) => {
      const before = await exportSiteSetup(tx, siteId);
      await replaceSetup(tx, siteId, setup, { restore: false });
      const after = await exportSiteSetup(tx, siteId);
      const changes = differences(before, after);
      result = { changes, saved: apply && changes.length > 0 };
      if (!result.saved) throw new Rollback();
      await recordAudit(tx, {
        actor,
        action: "site.imported",
        entity: "Site",
        entityId: siteId,
        summary: `Setup imported for site "${after.settings.displayName}"`,
        details: { changes: changes.length, buttons: after.buttons.length },
      });
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return result;
}

interface Resolved {
  // Each button's recipients as person ids, in the file's order.
  recipients: { personId: number; role: "RECIPIENT" | "FALLBACK" }[][];
  departments: { departmentId: number; hidden: boolean; personIds: number[] }[];
}

// The file's people and departments as rows, and its ids checked against
// the site's, every problem named before anything is written.
// Replaces a site's setup with a file's, inside the caller's transaction:
// checked first, every problem named, then written. With `restore` (D59's
// discard, putting back a published setup), an id that no longer exists
// anywhere is made again with that id, and someone HRT has since made
// inactive is kept, as they were valid when it was published.
export async function replaceSetup(
  tx: Prisma.TransactionClient,
  siteId: number,
  setup: SiteSetup,
  { restore }: { restore: boolean },
): Promise<void> {
  const resolved = await resolveSetup(tx, siteId, setup, restore);
  await writeSetup(tx, siteId, setup, resolved);
}

async function resolveSetup(
  tx: Prisma.TransactionClient,
  siteId: number,
  setup: SiteSetup,
  restore: boolean,
): Promise<Resolved> {
  const problems: Problem[] = [];
  const add = (path: string, rule: string, sentence: string) =>
    problems.push({ path, rule, sentence });

  const current = await tx.button.findMany({
    where: { siteId },
    select: {
      id: true,
      fields: { select: { id: true } },
      couriers: { select: { id: true } },
      recipients: { select: { personId: true, role: true } },
    },
  });
  const currentById = new Map(current.map((button) => [button.id, button]));

  // The file's ids that are some row's, anywhere: when restoring, an id
  // that's no one's is made again.
  const ids = (list: (b: SetupButton) => { id?: number }[]) =>
    setup.buttons
      .flatMap(list)
      .flatMap((item) => (item.id === undefined ? [] : [item.id]));
  const taken = async (
    find: (args: {
      where: { id: { in: number[] } };
      select: { id: true };
    }) => Promise<{ id: number }[]>,
    wanted: number[],
  ) =>
    new Set(
      (await find({ where: { id: { in: wanted } }, select: { id: true } })).map(
        (row) => row.id,
      ),
    );
  const takenButtons = await taken(
    (args) => tx.button.findMany(args),
    ids((b) => [b]),
  );
  const takenFields = await taken(
    (args) => tx.buttonField.findMany(args),
    ids((b) => b.fields),
  );
  const takenCouriers = await taken(
    (args) => tx.deliveryCompany.findMany(args),
    ids((b) => b.couriers),
  );
  const unknownTo = (own: Set<number>, takenIds: Set<number>, id: number) =>
    !own.has(id) && !(restore && !takenIds.has(id));

  const people = new Map<string, { id: number; isActive: boolean }[]>();
  for (const person of await tx.person.findMany({
    select: {
      id: true,
      isActive: true,
      emailOverride: true,
      derivedEmail: true,
    },
  })) {
    const email = emailOf(person);
    people.set(email, [...(people.get(email) ?? []), person]);
  }
  const personFor = (email: string, path: string, listed: boolean) => {
    const found = people.get(email) ?? [];
    const [person] = found;
    if (person === undefined) {
      add(
        path,
        "person_not_found",
        `No one in HRT's people has the email ${email}.`,
      );
    } else if (found.length > 1) {
      add(
        path,
        "email_ambiguous",
        `More than one person has the email ${email}.`,
      );
    } else if (!person.isActive && !listed && !restore) {
      add(
        path,
        "person_inactive",
        `${email} is no longer active in HRT, so they can't be added.`,
      );
    } else {
      return person.id;
    }
    return 0;
  };

  const recipients = setup.buttons.map((button, i) => {
    const own =
      button.id === undefined ? undefined : currentById.get(button.id);
    if (
      button.id !== undefined &&
      unknownTo(new Set(currentById.keys()), takenButtons, button.id)
    ) {
      add(
        `buttons[${String(i)}].id`,
        "not_this_sites",
        "This button isn't one of this site's. Leave its id out to add it as a new one.",
      );
    }
    const ownFields = new Set(own?.fields.map((f) => f.id));
    button.fields.forEach((field, j) => {
      if (
        field.id !== undefined &&
        unknownTo(ownFields, takenFields, field.id)
      ) {
        add(
          `buttons[${String(i)}].fields[${String(j)}].id`,
          "not_this_buttons",
          "This question isn't on this button. Leave its id out to add it as a new one.",
        );
      }
    });
    const ownCouriers = new Set(own?.couriers.map((c) => c.id));
    button.couriers.forEach((courier, j) => {
      if (
        courier.id !== undefined &&
        unknownTo(ownCouriers, takenCouriers, courier.id)
      ) {
        add(
          `buttons[${String(i)}].couriers[${String(j)}].id`,
          "not_this_buttons",
          "This courier isn't on this button. Leave its id out to add it as a new one.",
        );
      }
    });
    return button.recipients.map(({ email, role }, j) => {
      const listedHere = (personId: number) =>
        own?.recipients.some(
          (r) => r.personId === personId && r.role === role,
        ) ?? false;
      const candidates = people.get(email) ?? [];
      const listed =
        candidates.length === 1 && listedHere(candidates[0]?.id ?? 0);
      return {
        personId: personFor(
          email,
          `buttons[${String(i)}].recipients[${String(j)}].email`,
          listed,
        ),
        role,
      };
    });
  });

  const departmentsByName = new Map<string, number[]>();
  for (const department of await tx.department.findMany({
    where: { isActive: true },
    select: { id: true, name: true },
  })) {
    const name = department.name.toLocaleLowerCase("en-AU");
    departmentsByName.set(name, [
      ...(departmentsByName.get(name) ?? []),
      department.id,
    ]);
  }
  const contacts = await tx.departmentContact.findMany({
    where: { siteId },
    select: { departmentId: true, personId: true },
  });
  const departments = setup.departments.map((entry, i) => {
    const found =
      departmentsByName.get(entry.name.toLocaleLowerCase("en-AU")) ?? [];
    const [departmentId = 0] = found;
    if (found.length === 0) {
      add(
        `departments[${String(i)}].name`,
        "department_not_found",
        `There's no active department named "${entry.name}".`,
      );
    } else if (found.length > 1) {
      add(
        `departments[${String(i)}].name`,
        "department_ambiguous",
        `More than one active department is named "${entry.name}".`,
      );
    }
    const personIds = entry.contacts.map((email, j) => {
      const candidates = people.get(email) ?? [];
      const listed =
        candidates.length === 1 &&
        contacts.some(
          (c) =>
            c.departmentId === departmentId && c.personId === candidates[0]?.id,
        );
      return personFor(
        email,
        `departments[${String(i)}].contacts[${String(j)}]`,
        listed,
      );
    });
    return { departmentId, hidden: entry.hidden, personIds };
  });

  if (problems.length > 0) throw refusal(problems);
  return { recipients, departments };
}

// Writes the file over the site's setup. Checked already, so every id and
// person in it is the site's or real.
async function writeSetup(
  tx: Prisma.TransactionClient,
  siteId: number,
  setup: SiteSetup,
  resolved: Resolved,
): Promise<void> {
  await tx.site.update({ where: { id: siteId }, data: setup.settings });

  const kept = new Set(
    setup.buttons.flatMap((button) =>
      button.id === undefined ? [] : [button.id],
    ),
  );
  const gone = (
    await tx.button.findMany({ where: { siteId }, select: { id: true } })
  )
    .map((button) => button.id)
    .filter((id) => !kept.has(id));
  const ofGone = { where: { buttonId: { in: gone } } };
  await tx.buttonField.deleteMany(ofGone);
  await tx.deliveryCompany.deleteMany(ofGone);
  await tx.buttonRecipient.deleteMany(ofGone);
  await tx.button.deleteMany({ where: { id: { in: gone } } });

  for (const [position, button] of setup.buttons.entries()) {
    const input: SaveButtonRequest = {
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
      fields: button.fields,
      couriers: button.couriers,
      recipients: resolved.recipients[position] ?? [],
    };
    const data = {
      ...buttonColumns(input),
      position,
      isActive: button.isActive,
    };
    const { id } =
      button.id === undefined
        ? await tx.button.create({ data: { ...data, siteId } })
        : // Checked: the site's own, or (restoring) no one's, made again.
          await tx.button.upsert({
            where: { id: button.id },
            create: { ...data, siteId, id: button.id },
            update: data,
          });
    await writeLists(tx, id, input);
  }

  await tx.departmentContact.deleteMany({ where: { siteId } });
  await tx.siteHiddenDepartment.deleteMany({ where: { siteId } });
  await tx.departmentContact.createMany({
    data: resolved.departments.flatMap(({ departmentId, personIds }) =>
      personIds.map((personId) => ({ siteId, departmentId, personId })),
    ),
  });
  await tx.siteHiddenDepartment.createMany({
    data: resolved.departments
      .filter(({ hidden }) => hidden)
      .map(({ departmentId }) => ({ siteId, departmentId })),
  });
}

// What changed between two exports of a site, a line each, for the person
// running the import. Names and labels only, never people.
export function differences(before: SiteSetup, after: SiteSetup): string[] {
  const lines: string[] = [];
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);

  for (const key of Object.keys(
    after.settings,
  ) as (keyof SiteSetup["settings"])[]) {
    if (!same(before.settings[key], after.settings[key])) {
      lines.push(`Setting ${key} changed`);
    }
  }

  const beforeIds = new Set(before.buttons.map((b) => b.id));
  const afterIds = new Set(after.buttons.map((b) => b.id));
  for (const button of before.buttons) {
    if (!afterIds.has(button.id))
      lines.push(`Button "${button.label}" deleted`);
  }
  for (const button of after.buttons) {
    const old = before.buttons.find((b) => b.id === button.id);
    if (old === undefined) {
      lines.push(`Button "${button.label}" added`);
    } else if (!same(old, button)) {
      lines.push(`Button "${button.label}" changed`);
    }
  }
  const order = (buttons: SiteSetup["buttons"], ids: Set<number | undefined>) =>
    buttons.map((b) => b.id).filter((id) => ids.has(id));
  if (!same(order(before.buttons, afterIds), order(after.buttons, beforeIds))) {
    lines.push("Buttons reordered");
  }

  const names = new Set([
    ...before.departments.map((d) => d.name),
    ...after.departments.map((d) => d.name),
  ]);
  for (const name of [...names].sort((a, b) => a.localeCompare(b, "en-AU"))) {
    const old = before.departments.find((d) => d.name === name);
    const now = after.departments.find((d) => d.name === name);
    if ((old?.hidden ?? false) !== (now?.hidden ?? false)) {
      lines.push(
        `Department "${name}" ${now?.hidden === true ? "hidden" : "shown"}`,
      );
    }
    if (!same(old?.contacts ?? [], now?.contacts ?? [])) {
      lines.push(
        (now?.contacts.length ?? 0) === 0
          ? `Department "${name}" back to its HRT managers`
          : `Department "${name}" contacts set (${String(now?.contacts.length)})`,
      );
    }
  }
  return lines;
}
