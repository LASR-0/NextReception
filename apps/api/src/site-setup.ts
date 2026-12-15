import {
  type RecipientInput,
  SITE_SETUP_FORMAT,
  type SaveButtonRequest,
  type SetupButton,
  type SetupDepartment,
  type SetupRecipient,
  SiteSetup,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import {
  buttonColumns,
  listButtons,
  recipientInputOf,
  recipientProblems,
  writeLists,
} from "./buttons.js";
import type { Database, DatabaseClient } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";
import { imageProblems } from "./images.js";
import { type Problem, pathText, refusal } from "./parse-body.js";
import { HttpError } from "./errors.js";

// A site's whole setup as a setup file (brief 2, F2; D43): its settings,
// its buttons with their questions, couriers and recipients, and its
// hidden departments. People are written by email, departments by name,
// and everything in a fixed order, so the same setup always gives the same
// file.

// The email a person is known by: the dashboard's override, or HRT's rule.
export function emailOf(person: {
  emailOverride: string | null;
  derivedEmail: string;
}): string {
  return (person.emailOverride ?? person.derivedEmail).toLowerCase();
}

const ROLE_ORDER = { RECIPIENT: 0, FALLBACK: 1 } as const;
const KIND_ORDER = { PERSON: 0, DEPARTMENT_MANAGERS: 1, JOB_TITLE: 2 } as const;

// What a setup file's recipient is called, to sort by.
const recipientText = (recipient: SetupRecipient) =>
  recipient.kind === "PERSON"
    ? recipient.email
    : recipient.kind === "DEPARTMENT_MANAGERS"
      ? recipient.department
      : recipient.jobTitle;

// The site's setup as it is in the tables. Only active departments the site
// hides are written (E3); who answers for one is HRT's (D84). The file is
// checked against its schema, so an export the import would refuse fails
// here instead.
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
  const hidden = await db.siteHiddenDepartment.findMany({
    where: { siteId, department: { isActive: true } },
    select: { department: { select: { name: true } } },
  });

  const personIds = new Set(
    buttons.flatMap((b) =>
      b.recipients.flatMap((r) => (r.kind === "PERSON" ? [r.person.id] : [])),
    ),
  );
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
    // Images only when there are some, so a setup published before they
    // could be added reads the same as one without.
    ...(button.directionsImageId === null
      ? {}
      : { directionsImageId: button.directionsImageId }),
    fields: button.fields.map((field) => ({
      id: field.id,
      type: field.type,
      title: field.title,
      placeholder: field.placeholder,
      required: field.required,
      ...(field.options === undefined ? {} : { options: field.options }),
      isActive: field.isActive,
    })),
    couriers: button.couriers.map(
      ({ id, name, routing, isActive, logoImageId }) => ({
        id,
        name,
        routing,
        isActive,
        ...(logoImageId === null ? {} : { logoImageId }),
      }),
    ),
    recipients: button.recipients
      .map((recipient): SetupRecipient => {
        switch (recipient.kind) {
          case "PERSON":
            return {
              kind: "PERSON",
              email: email(recipient.person.id),
              role: recipient.role,
            };
          case "DEPARTMENT_MANAGERS":
            return {
              kind: "DEPARTMENT_MANAGERS",
              department: recipient.department.name,
              role: recipient.role,
            };
          case "JOB_TITLE":
            return {
              kind: "JOB_TITLE",
              jobTitle: recipient.jobTitle,
              role: recipient.role,
            };
        }
      })
      .sort(
        (a, b) =>
          ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
          KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
          byText(recipientText(a), recipientText(b)),
      ),
  }));

  const departments = hidden.map((row): SetupDepartment => ({
    name: row.department.name,
    hidden: true,
  }));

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
    departments: departments.sort((a, b) => byText(a.name, b.name)),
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
// departments' hidden flags. All in one transaction, with one
// audit event; any problem refuses the whole file, naming each. Without
// `apply`, a dry run: the same work, rolled back, giving what would
// change. People are found by email and departments by name; someone HRT
// has made inactive is only kept where already listed (as D2 and E2), and
// so are a department and a job title that couldn't be added now (D85).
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

// Where the nth item that isn't null is in the whole list.
function indexAmong(items: readonly unknown[], n: number): number {
  let seen = -1;
  for (const [i, item] of items.entries()) {
    if (item === null) continue;
    seen += 1;
    if (seen === n) return i;
  }
  return n;
}

interface Resolved {
  // Each button's recipients, people and departments by id, in the file's
  // order.
  recipients: RecipientInput[][];
  departments: { departmentId: number; hidden: boolean }[];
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
      recipients: {
        select: {
          kind: true,
          personId: true,
          departmentId: true,
          jobTitle: true,
          role: true,
        },
      },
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

  // Departments by name, lowercased: the active ones, then (so one listed
  // already still reads back) those HRT has made inactive.
  const allDepartments = await tx.department.findMany({
    select: { id: true, name: true, isActive: true },
  });
  const departmentsNamed = (name: string) => {
    const key = name.toLocaleLowerCase("en-AU");
    const named = allDepartments.filter(
      (d) => d.name.toLocaleLowerCase("en-AU") === key,
    );
    const active = named.filter((d) => d.isActive);
    return active.length > 0 ? active : named;
  };
  const fileFields = {
    personId: "email",
    departmentId: "department",
    jobTitle: "jobTitle",
  } as const;

  const recipients: RecipientInput[][] = [];
  for (const [i, button] of setup.buttons.entries()) {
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
    const at = (j: number, field: string) =>
      `buttons[${String(i)}].recipients[${String(j)}].${field}`;
    const resolvedHere = button.recipients.map(
      (recipient, j): RecipientInput => {
        switch (recipient.kind) {
          case "PERSON": {
            const { email, role } = recipient;
            const candidates = people.get(email) ?? [];
            const listed =
              candidates.length === 1 &&
              (own?.recipients.some(
                (r) =>
                  r.kind === "PERSON" &&
                  r.personId === candidates[0]?.id &&
                  r.role === role,
              ) ??
                false);
            return {
              kind: "PERSON",
              personId: personFor(email, at(j, "email"), listed),
              role,
            };
          }
          case "DEPARTMENT_MANAGERS": {
            const found = departmentsNamed(recipient.department);
            if (found.length === 0) {
              add(
                at(j, "department"),
                "department_not_found",
                `There's no department named "${recipient.department}".`,
              );
            } else if (found.length > 1) {
              add(
                at(j, "department"),
                "department_ambiguous",
                `More than one department is named "${recipient.department}".`,
              );
            }
            return {
              kind: "DEPARTMENT_MANAGERS",
              departmentId: found.length === 1 ? (found[0]?.id ?? 0) : 0,
              role: recipient.role,
            };
          }
          case "JOB_TITLE":
            return recipient;
        }
      },
    );
    recipients.push(resolvedHere);
    // A department or job title that couldn't be added now, unless it's
    // listed already or a published setup is being put back. People were
    // checked above, by email.
    if (!restore) {
      const checkable = resolvedHere.map((r) =>
        r.kind === "DEPARTMENT_MANAGERS" && r.departmentId === 0 ? null : r,
      );
      for (const problem of await recipientProblems(
        tx,
        siteId,
        checkable.filter((r) => r !== null),
        own?.recipients.map(recipientInputOf) ?? [],
      )) {
        if (problem.field === "personId") continue;
        const index = indexAmong(checkable, problem.index);
        add(
          at(index, fileFields[problem.field]),
          problem.rule,
          problem.sentence,
        );
      }
    }
  }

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
    return { departmentId, hidden: entry.hidden };
  });

  // Images must be on this server, uploaded for what they're used as.
  for (const [i, button] of setup.buttons.entries()) {
    for (const { path, rule, sentence } of await imageProblems(tx, button)) {
      add(pathText(["buttons", i, ...path]), rule, sentence);
    }
  }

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
      directionsImageId: button.directionsImageId ?? null,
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

  await tx.siteHiddenDepartment.deleteMany({ where: { siteId } });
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
  }
  return lines;
}
