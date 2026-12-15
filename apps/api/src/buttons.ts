import {
  type Button,
  type ButtonList,
  type ButtonRecipient,
  type PersonSummary,
  type RecipientInput,
  type SaveButtonRequest,
  recipientKey,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import { imageProblems } from "./images.js";
import { Prisma } from "./generated/prisma/client.js";
import { type Problem, pathText, refusal } from "./parse-body.js";
import {
  byName,
  jobTitleKey,
  personSummarySelect,
  toPersonSummary,
} from "./people.js";

// A site's buttons (brief 2, D2), saved whole: the button with its
// questions, couriers and recipients (the commit map's question 1). The
// contract checks the button's own rules (SaveButtonRequest); the rules
// here need the database: the people and departments exist, a job title is
// held at the site, the ids are this button's, and the site's own rules
// about sign-out buttons.

type Tx = Prisma.TransactionClient;

const include = {
  site: { select: { locationId: true } },
  fields: { orderBy: { position: "asc" } },
  couriers: { orderBy: { position: "asc" } },
  recipients: {
    include: {
      person: { select: personSummarySelect },
      department: {
        select: {
          id: true,
          name: true,
          isActive: true,
          managers: {
            select: {
              person: { select: { ...personSummarySelect, locationId: true } },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.ButtonInclude;

type ButtonRow = Prisma.ButtonGetPayload<{ include: typeof include }>;
type RecipientRow = ButtonRow["recipients"][number];

const ROLE_ORDER = { RECIPIENT: 0, FALLBACK: 1 } as const;
const KIND_ORDER = { PERSON: 0, DEPARTMENT_MANAGERS: 1, JOB_TITLE: 2 } as const;

// A recipient row as the input that would make it again.
export function recipientInputOf(row: {
  kind: RecipientInput["kind"];
  personId: number | null;
  departmentId: number | null;
  jobTitle: string | null;
  role: RecipientInput["role"];
}): RecipientInput {
  switch (row.kind) {
    case "PERSON":
      return { kind: "PERSON", personId: row.personId ?? 0, role: row.role };
    case "DEPARTMENT_MANAGERS":
      return {
        kind: "DEPARTMENT_MANAGERS",
        departmentId: row.departmentId ?? 0,
        role: row.role,
      };
    case "JOB_TITLE":
      return {
        kind: "JOB_TITLE",
        jobTitle: row.jobTitle ?? "",
        role: row.role,
      };
  }
}

// Everyone active at a site's location who holds a job title, by name.
type TitleHolders = (siteId: number, jobTitle: string) => PersonSummary[];

// The holders of the job titles on these buttons, read only if one has any.
async function titleHoldersFor(
  client: DatabaseClient,
  buttons: readonly ButtonRow[],
): Promise<TitleHolders> {
  const withTitles = buttons.filter((button) =>
    button.recipients.some((r) => r.kind === "JOB_TITLE"),
  );
  if (withTitles.length === 0) return () => [];
  const sites = await client.site.findMany({
    where: { id: { in: [...new Set(withTitles.map((b) => b.siteId))] } },
    select: { id: true, locationId: true },
  });
  const people = await client.person.findMany({
    where: {
      isActive: true,
      locationId: { in: sites.map((site) => site.locationId) },
    },
    select: { ...personSummarySelect, title: true, locationId: true },
  });
  const locationOf = new Map(sites.map((site) => [site.id, site.locationId]));
  return (siteId, jobTitle) =>
    people
      .filter(
        (person) =>
          person.locationId === locationOf.get(siteId) &&
          jobTitleKey(person.title) === jobTitleKey(jobTitle),
      )
      .map(toPersonSummary)
      .sort(byName);
}

function toRecipient(
  row: RecipientRow,
  site: { id: number; locationId: number },
  holders: TitleHolders,
): ButtonRecipient {
  if (row.kind === "DEPARTMENT_MANAGERS" && row.department !== null) {
    // Only its managers based at the button's site are told (D86).
    const { managers, ...department } = row.department;
    return {
      kind: "DEPARTMENT_MANAGERS",
      role: row.role,
      department,
      managers: managers
        .filter(({ person }) => person.locationId === site.locationId)
        .map(({ person }) => toPersonSummary(person))
        .sort(byName),
    };
  }
  if (row.kind === "JOB_TITLE" && row.jobTitle !== null) {
    return {
      kind: "JOB_TITLE",
      role: row.role,
      jobTitle: row.jobTitle,
      people: holders(site.id, row.jobTitle),
    };
  }
  if (row.person === null) {
    throw new Error(`Button recipient ${String(row.id)} has nothing set`);
  }
  return {
    kind: "PERSON",
    role: row.role,
    person: toPersonSummary(row.person),
  };
}

// What a recipient is called, to sort by.
const recipientName = (recipient: ButtonRecipient) =>
  recipient.kind === "PERSON"
    ? recipient.person.name
    : recipient.kind === "DEPARTMENT_MANAGERS"
      ? recipient.department.name
      : recipient.jobTitle;

function toButton(button: ButtonRow, holders: TitleHolders): Button {
  const recipients = button.recipients
    .map((row) =>
      toRecipient(
        row,
        { id: button.siteId, locationId: button.site.locationId },
        holders,
      ),
    )
    .sort(
      (a, b) =>
        ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        recipientName(a).localeCompare(recipientName(b), "en-AU"),
    );
  return {
    id: button.id,
    siteId: button.siteId,
    type: button.type,
    internalName: button.internalName,
    label: button.label,
    description: button.description,
    iconPreset: button.iconPreset as Button["iconPreset"],
    position: button.position,
    isActive: button.isActive,
    hostScope: button.hostScope,
    defaultVisitMinutes: button.defaultVisitMinutes,
    thanksHeader: button.thanksHeader,
    thanksBody: button.thanksBody,
    returningVisitors: button.returningVisitors,
    deliveryDirections: button.deliveryDirections,
    directionsImageId: button.directionsImageId,
    fields: button.fields.map((field) => ({
      id: field.id,
      type: field.fieldType,
      title: field.title,
      placeholder: field.placeholder,
      required: field.required,
      ...(field.fieldType === "CHOICE"
        ? { options: (field.options ?? []) as string[] }
        : {}),
      isActive: field.isActive,
    })),
    couriers: button.couriers.map((courier) => ({
      id: courier.id,
      name: courier.name,
      routing: courier.routing,
      isActive: courier.isActive,
      logoImageId: courier.logoImageId,
    })),
    recipients,
  };
}

const noSite = () =>
  new HttpError("not_found", "There's no site with that id.");
const noButton = () =>
  new HttpError("not_found", "There's no button with that id.");

// A site's buttons in order, active or not.
export async function listButtons(
  db: DatabaseClient,
  siteId: number,
): Promise<ButtonList> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    include: {
      buttons: { include, orderBy: [{ position: "asc" }, { id: "asc" }] },
    },
  });
  if (site === null) throw noSite();
  const holders = await titleHoldersFor(db, site.buttons);
  return { buttons: site.buttons.map((button) => toButton(button, holders)) };
}

// One button as the dashboard reads it.
async function asButton(
  client: DatabaseClient,
  button: ButtonRow,
): Promise<Button> {
  return toButton(button, await titleHoldersFor(client, [button]));
}

export async function getButton(db: Database, id: number): Promise<Button> {
  const button = await db.button.findUnique({ where: { id }, include });
  if (button === null) throw noButton();
  return asButton(db, button);
}

// A new button at the end of the site's list, active.
export async function createButton(
  db: Database,
  siteId: number,
  input: SaveButtonRequest,
  actor: string,
): Promise<Button> {
  return db.$transaction(async (tx) => {
    const site = await tx.site.findUnique({ where: { id: siteId } });
    if (site === null) throw noSite();
    await checkAgainstDatabase(tx, input, { siteId, existing: null });

    const position = await tx.button.count({ where: { siteId } });
    const { id } = await tx.button.create({
      data: { ...buttonColumns(input), siteId, position, isActive: true },
    });
    const saved = await writeLists(tx, id, input);
    await recordAudit(tx, {
      actor,
      action: "button.created",
      entity: "Button",
      entityId: id,
      summary: `Button "${saved.label}" added to site "${site.displayName}"`,
      details: listCounts(saved),
    });
    return asButton(tx, saved);
  });
}

// Saves a whole button over the one there.
export async function saveButton(
  db: Database,
  id: number,
  input: SaveButtonRequest,
  actor: string,
): Promise<Button> {
  return db.$transaction(async (tx) => {
    const existing = await tx.button.findUnique({ where: { id }, include });
    if (existing === null) throw noButton();
    await checkAgainstDatabase(tx, input, {
      siteId: existing.siteId,
      existing,
    });

    await tx.button.update({ where: { id }, data: buttonColumns(input) });
    const saved = await writeLists(tx, id, input);
    await recordAudit(tx, {
      actor,
      action: "button.saved",
      entity: "Button",
      entityId: id,
      summary: `Button "${saved.label}" saved`,
      details: listCounts(saved),
    });
    return asButton(tx, saved);
  });
}

export const buttonColumns = (input: SaveButtonRequest) => ({
  type: input.type,
  internalName: input.internalName,
  label: input.label,
  description: input.description,
  iconPreset: input.iconPreset,
  hostScope: input.hostScope,
  defaultVisitMinutes: input.defaultVisitMinutes,
  thanksHeader: input.thanksHeader,
  thanksBody: input.thanksBody,
  returningVisitors: input.returningVisitors,
  deliveryDirections: input.deliveryDirections,
  directionsImageId: input.directionsImageId ?? null,
});

const listCounts = (button: ButtonRow) => ({
  siteId: button.siteId,
  type: button.type,
  fields: button.fields.length,
  couriers: button.couriers.length,
  recipients: button.recipients.length,
});

// The questions, couriers and recipients as sent: those sent with an id are
// updated, the rest are new, and those left out are deleted (D54: real
// deletes until brief 3's visits point at them). Positions follow the
// order sent. Recipients are replaced.
export async function writeLists(
  tx: Tx,
  buttonId: number,
  input: SaveButtonRequest,
): Promise<ButtonRow> {
  const kept = (items: readonly { id?: number | undefined }[]) =>
    items.flatMap((item) => (item.id === undefined ? [] : [item.id]));

  await tx.buttonField.deleteMany({
    where: { buttonId, id: { notIn: kept(input.fields) } },
  });
  for (const [position, field] of input.fields.entries()) {
    const data = {
      fieldType: field.type,
      position,
      title: field.title,
      placeholder: field.placeholder,
      required: field.required,
      options: field.options ?? Prisma.DbNull,
      isActive: field.isActive,
    };
    if (field.id === undefined) {
      await tx.buttonField.create({ data: { ...data, buttonId } });
    } else {
      // The button's own (checked before); or, putting back a published
      // setup (D59), one deleted since, made again with its id.
      await tx.buttonField.upsert({
        where: { id: field.id },
        create: { ...data, id: field.id, buttonId },
        update: data,
      });
    }
  }

  await tx.deliveryCompany.deleteMany({
    where: { buttonId, id: { notIn: kept(input.couriers) } },
  });
  for (const [position, courier] of input.couriers.entries()) {
    const data = {
      name: courier.name,
      routing: courier.routing,
      isActive: courier.isActive,
      logoImageId: courier.logoImageId ?? null,
      position,
    };
    if (courier.id === undefined) {
      await tx.deliveryCompany.create({ data: { ...data, buttonId } });
    } else {
      await tx.deliveryCompany.upsert({
        where: { id: courier.id },
        create: { ...data, id: courier.id, buttonId },
        update: data,
      });
    }
  }

  await tx.buttonRecipient.deleteMany({ where: { buttonId } });
  await tx.buttonRecipient.createMany({
    data: input.recipients.map((recipient) => ({
      buttonId,
      kind: recipient.kind,
      personId: recipient.kind === "PERSON" ? recipient.personId : null,
      departmentId:
        recipient.kind === "DEPARTMENT_MANAGERS"
          ? recipient.departmentId
          : null,
      jobTitle: recipient.kind === "JOB_TITLE" ? recipient.jobTitle : null,
      role: recipient.role,
    })),
  });

  return tx.button.findUniqueOrThrow({ where: { id: buttonId }, include });
}

// The rules that need the database, all checked before anything is
// written; every one broken is refused together.
async function checkAgainstDatabase(
  tx: Tx,
  input: SaveButtonRequest,
  { siteId, existing }: { siteId: number; existing: ButtonRow | null },
): Promise<void> {
  const problems: Problem[] = [];
  const add = (path: (string | number)[], rule: string, sentence: string) =>
    problems.push({ path: pathText(path), rule, sentence });

  // Ids sent must be this button's own.
  const ownFields = new Set(existing?.fields.map((f) => f.id));
  input.fields.forEach((field, i) => {
    if (field.id !== undefined && !ownFields.has(field.id)) {
      add(
        ["fields", i, "id"],
        "not_this_buttons",
        "This question isn't on this button. Leave its id out to add it as a new one.",
      );
    }
  });
  const ownCouriers = new Set(existing?.couriers.map((c) => c.id));
  input.couriers.forEach((courier, i) => {
    if (courier.id !== undefined && !ownCouriers.has(courier.id)) {
      add(
        ["couriers", i, "id"],
        "not_this_buttons",
        "This courier isn't on this button. Leave its id out to add it as a new one.",
      );
    }
  });

  // Recipients are people HRT has, departments with a manager based at the
  // site (D86), and job titles held at the site (D85). One HRT has since made inactive, or a title no one at
  // the site holds any more, stays where it is until an admin removes it,
  // but can't be added.
  for (const { index, field, rule, sentence } of await recipientProblems(
    tx,
    siteId,
    input.recipients,
    existing?.recipients.map(recipientInputOf) ?? [],
  )) {
    add(["recipients", index, field], rule, sentence);
  }

  // Images uploaded for what they're used as.
  for (const { path, rule, sentence } of await imageProblems(tx, input)) {
    add(path, rule, sentence);
  }

  // A site has one sign-out button at most.
  if (input.type === "SIGN_OUT") {
    const others = await tx.button.count({
      where: {
        siteId,
        type: "SIGN_OUT",
        ...(existing === null ? {} : { id: { not: existing.id } }),
      },
    });
    if (others > 0) {
      add(
        ["type"],
        "one_sign_out_per_site",
        "This site already has a sign-out button. A site has one at most.",
      );
    }
  }

  // A site keeps a way to sign out (D46): turning its only active sign-out
  // button into another type needs the home screen's.
  if (
    existing?.type === "SIGN_OUT" &&
    existing.isActive &&
    input.type !== "SIGN_OUT"
  ) {
    const site = await tx.site.findUniqueOrThrow({ where: { id: siteId } });
    if (!site.showSignOutButton) {
      add(
        ["type"],
        "needs_a_way_to_sign_out",
        "Visitors need a way to sign out. Show the sign-out button on the home screen before changing this one.",
      );
    }
  }

  if (problems.length > 0) throw refusal(problems);
}

export interface RecipientProblem {
  // Which recipient, and which of its fields.
  index: number;
  field: "personId" | "departmentId" | "jobTitle";
  rule: string;
  sentence: string;
}

// What's wrong with a button's recipients, given those it has already
// (which are kept as they are). Also checks a setup file's, at import.
export async function recipientProblems(
  client: DatabaseClient,
  siteId: number,
  recipients: readonly RecipientInput[],
  listed: readonly RecipientInput[],
): Promise<RecipientProblem[]> {
  const problems: RecipientProblem[] = [];
  const add = (
    [, index, field]: ["recipients", number, RecipientProblem["field"]],
    rule: string,
    sentence: string,
  ) => problems.push({ index, field, rule, sentence });
  const isListed = new Set(listed.map((r) => `${recipientKey(r)} ${r.role}`));

  const idsOf = <Kind extends RecipientInput["kind"]>(kind: Kind) =>
    recipients.flatMap((r) =>
      r.kind === kind ? [r as Extract<RecipientInput, { kind: Kind }>] : [],
    );
  const people = await client.person.findMany({
    where: { id: { in: idsOf("PERSON").map((r) => r.personId) } },
    select: { id: true, isActive: true },
  });
  const personActive = new Map(people.map((p) => [p.id, p.isActive]));
  const departments = await client.department.findMany({
    where: {
      id: { in: idsOf("DEPARTMENT_MANAGERS").map((r) => r.departmentId) },
    },
    select: {
      id: true,
      isActive: true,
      managers: {
        where: { person: { isActive: true } },
        select: { person: { select: { locationId: true } } },
      },
    },
  });
  const departmentById = new Map(departments.map((d) => [d.id, d]));
  const site = await client.site.findUniqueOrThrow({
    where: { id: siteId },
    select: { locationId: true },
  });
  const heldTitles = new Set<string>();
  if (idsOf("JOB_TITLE").length > 0) {
    for (const { title } of await client.person.findMany({
      where: { isActive: true, locationId: site.locationId },
      select: { title: true },
    })) {
      heldTitles.add(jobTitleKey(title));
    }
  }

  recipients.forEach((recipient, i) => {
    const already = isListed.has(
      `${recipientKey(recipient)} ${recipient.role}`,
    );
    switch (recipient.kind) {
      case "PERSON": {
        const active = personActive.get(recipient.personId);
        if (active === undefined) {
          add(
            ["recipients", i, "personId"],
            "person_not_found",
            "There's no one with that id in HRT's people.",
          );
        } else if (!active && !already) {
          add(
            ["recipients", i, "personId"],
            "person_inactive",
            "This person is no longer active in HRT, so they can't be added.",
          );
        }
        break;
      }
      case "DEPARTMENT_MANAGERS": {
        const department = departmentById.get(recipient.departmentId);
        if (department === undefined) {
          add(
            ["recipients", i, "departmentId"],
            "department_not_found",
            "There's no department with that id in HRT.",
          );
        } else if (!already && !department.isActive) {
          add(
            ["recipients", i, "departmentId"],
            "department_inactive",
            "This department is no longer active in HRT, so it can't be added.",
          );
        } else if (!already && department.managers.length === 0) {
          add(
            ["recipients", i, "departmentId"],
            "department_has_no_manager",
            "This department has no manager in HRT, so there's no one to tell. Update the data in HRT, then add it.",
          );
        } else if (
          !already &&
          !department.managers.some(
            ({ person }) => person.locationId === site.locationId,
          )
        ) {
          // Only managers based at the site are told (D86).
          add(
            ["recipients", i, "departmentId"],
            "department_has_no_manager_at_site",
            "This department's managers in HRT are all based at other sites, so no one here would be told. Update the data in HRT, then add it.",
          );
        }
        break;
      }
      case "JOB_TITLE": {
        if (!already && !heldTitles.has(jobTitleKey(recipient.jobTitle))) {
          add(
            ["recipients", i, "jobTitle"],
            "job_title_not_held",
            `No one active at this site has the job title "${recipient.jobTitle}" in HRT.`,
          );
        }
        break;
      }
    }
  });
  return problems;
}

// Puts a site's buttons in the order sent: every one of them, active or
// not, each once (the contract refuses repeats). Positions become 0, 1, 2
// and so on.
export async function reorderButtons(
  db: Database,
  siteId: number,
  buttonIds: readonly number[],
  actor: string,
): Promise<ButtonList> {
  await db.$transaction(async (tx) => {
    const site = await tx.site.findUnique({
      where: { id: siteId },
      include: { buttons: { select: { id: true } } },
    });
    if (site === null) throw noSite();

    const problems: Problem[] = [];
    const own = new Set(site.buttons.map((b) => b.id));
    buttonIds.forEach((id, i) => {
      if (!own.has(id)) {
        problems.push({
          path: pathText(["buttonIds", i]),
          rule: "not_this_sites",
          sentence: "This button isn't one of the site's.",
        });
      }
    });
    const sent = new Set(buttonIds);
    const missing = site.buttons.filter((b) => !sent.has(b.id)).length;
    if (missing > 0) {
      problems.push({
        path: "buttonIds",
        rule: "order_leaves_out",
        sentence: `The order leaves out ${String(missing)} of the site's ${missing === 1 ? "button" : "buttons"}: send every one.`,
      });
    }
    if (problems.length > 0) throw refusal(problems);

    for (const [position, id] of buttonIds.entries()) {
      await tx.button.update({ where: { id }, data: { position } });
    }
    await recordAudit(tx, {
      actor,
      action: "buttons.reordered",
      entity: "Site",
      entityId: siteId,
      summary: `Buttons reordered at site "${site.displayName}"`,
      details: { order: buttonIds.join(", ") },
    });
  });
  return listButtons(db, siteId);
}

// Takes a button off the kiosk, or puts it back. A button already so is
// left alone, with no audit event. A site has one sign-out button at most,
// active or not, so putting one back can't make two.
export async function setButtonActive(
  db: Database,
  id: number,
  isActive: boolean,
  actor: string,
): Promise<Button> {
  return db.$transaction(async (tx) => {
    const button = await tx.button.findUnique({ where: { id }, include });
    if (button === null) throw noButton();
    if (button.isActive === isActive) return asButton(tx, button);
    if (!isActive) await keepAWayToSignOut(tx, button);

    const saved = await tx.button.update({
      where: { id },
      data: { isActive },
      include,
    });
    await recordAudit(tx, {
      actor,
      action: isActive ? "button.reactivated" : "button.deactivated",
      entity: "Button",
      entityId: id,
      summary: `Button "${saved.label}" ${isActive ? "put back on" : "taken off"} the kiosk`,
      details: { siteId: saved.siteId },
    });
    return asButton(tx, saved);
  });
}

// Deletes a button with its questions, couriers and recipients (D54: real
// deletes until brief 3's visits point at buttons). The buttons after it
// move up a place.
export async function deleteButton(
  db: Database,
  id: number,
  actor: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const button = await tx.button.findUnique({ where: { id }, include });
    if (button === null) throw noButton();
    await keepAWayToSignOut(tx, button);

    await tx.buttonField.deleteMany({ where: { buttonId: id } });
    await tx.deliveryCompany.deleteMany({ where: { buttonId: id } });
    await tx.buttonRecipient.deleteMany({ where: { buttonId: id } });
    await tx.button.delete({ where: { id } });
    const rest = await tx.button.findMany({
      where: { siteId: button.siteId },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      select: { id: true, position: true },
    });
    for (const [position, other] of rest.entries()) {
      if (other.position !== position) {
        await tx.button.update({ where: { id: other.id }, data: { position } });
      }
    }
    await recordAudit(tx, {
      actor,
      action: "button.deleted",
      entity: "Button",
      entityId: id,
      summary: `Button "${button.label}" deleted`,
      details: listCounts(button),
    });
  });
}

// A site keeps a way to sign out (D46): its only active sign-out button
// can't go while the home screen's is hidden. (A site has one at most.)
async function keepAWayToSignOut(tx: Tx, button: ButtonRow): Promise<void> {
  if (button.type !== "SIGN_OUT" || !button.isActive) return;
  const site = await tx.site.findUniqueOrThrow({
    where: { id: button.siteId },
  });
  if (!site.showSignOutButton) {
    throw new HttpError(
      "conflict",
      "Visitors need a way to sign out. Show the sign-out button on the home screen first.",
      [{ path: "", rule: "needs_a_way_to_sign_out" }],
    );
  }
}

// Copies a button, with its questions, couriers and recipients, to the end
// of a site's list (brief 2, D4; architecture decision 11). The copy is the
// same but for its ids, active or not as the button is, recipients HRT has
// since made inactive included (still flagged). A job title is copied as it
// is, and means those holding it at the copy's site: perhaps no one, which
// the dashboard shows (D85); so does a department, whose managers at the
// copy's site are told (D86). To the same site, it's a duplicate. A site
// still has one sign-out button at most.
export async function copyButton(
  db: Database,
  id: number,
  siteId: number,
  actor: string,
): Promise<Button> {
  return db.$transaction(async (tx) => {
    const source = await tx.button.findUnique({ where: { id }, include });
    if (source === null) throw noButton();
    const site = await tx.site.findUnique({ where: { id: siteId } });
    if (site === null) {
      throw refusal([
        {
          path: "siteId",
          rule: "site_not_found",
          sentence: "There's no site with that id.",
        },
      ]);
    }
    if (source.type === "SIGN_OUT") {
      const signOuts = await tx.button.count({
        where: { siteId, type: "SIGN_OUT" },
      });
      if (signOuts > 0) {
        throw refusal([
          {
            path: "siteId",
            rule: "one_sign_out_per_site",
            sentence:
              "That site already has a sign-out button. A site has one at most.",
          },
        ]);
      }
    }

    const position = await tx.button.count({ where: { siteId } });
    const { id: copyId } = await tx.button.create({
      data: {
        ...buttonColumns(asInput(source)),
        siteId,
        position,
        isActive: source.isActive,
      },
    });
    const copy = await writeLists(tx, copyId, asInput(source));
    await recordAudit(tx, {
      actor,
      action: "button.copied",
      entity: "Button",
      entityId: copyId,
      summary: `Button "${copy.label}" copied to site "${site.displayName}"`,
      details: {
        ...listCounts(copy),
        fromButtonId: id,
        fromSiteId: source.siteId,
      },
    });
    return asButton(tx, copy);
  });
}

// A saved button as the input that would make it again, without ids, so
// writeLists makes new questions and couriers.
function asInput(button: ButtonRow): SaveButtonRequest {
  const saved = toButton(button, () => []);
  return {
    type: saved.type,
    internalName: saved.internalName,
    label: saved.label,
    description: saved.description,
    iconPreset: saved.iconPreset,
    hostScope: saved.hostScope,
    defaultVisitMinutes: saved.defaultVisitMinutes,
    thanksHeader: saved.thanksHeader,
    thanksBody: saved.thanksBody,
    returningVisitors: saved.returningVisitors,
    deliveryDirections: saved.deliveryDirections,
    // The same images: they never change, so both buttons can use them.
    directionsImageId: saved.directionsImageId,
    fields: saved.fields.map((field) => ({
      type: field.type,
      title: field.title,
      placeholder: field.placeholder,
      required: field.required,
      ...(field.options === undefined ? {} : { options: field.options }),
      isActive: field.isActive,
    })),
    couriers: saved.couriers.map(
      ({ name, routing, isActive, logoImageId }) => ({
        name,
        routing,
        isActive,
        logoImageId,
      }),
    ),
    recipients: button.recipients.map(recipientInputOf),
  };
}
