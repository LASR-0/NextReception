import type {
  KioskAnswer,
  KioskButton,
  KioskConfig,
  KioskCourier,
  KioskSignIn,
  KioskSignInRequest,
  SetupButton,
  SiteSetup,
} from "@nextreception/contract";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { FieldType, Prisma } from "./generated/prisma/client.js";
import { NOT_SHOWN, buildKioskConfig } from "./kiosk-config.js";
import { type Problem, pathText, refusal } from "./parse-body.js";
import {
  decodePhoto,
  keptPhoto,
  reencodePhoto,
  withStoredPhoto,
} from "./photos.js";
import {
  NOT_PUBLISHED,
  kioskDepartments,
  siteLocationId,
  publishedKioskSetup,
  publishedSetup,
} from "./publish.js";
import { routeVisit } from "./routing.js";
import { readNumberSetting } from "./settings.js";

// Signing in at the kiosk (brief 3, E2). The kiosk app is trusted to
// behave, not to be right: every sign-in is checked against what the
// device's site last published (D59), as built for the configuration
// version the app reads (D57), before anything is saved. A visit keeps
// snapshots of what it showed (data model rule 1), and links to the
// button, questions and courier only while they still exist (D67, D68).
// Nothing a visitor typed is logged, here or by the routes.

const DAY_MS = 86_400_000;

type AskingButton = Exclude<KioskButton, { type: "SIGN_OUT" }>;
type KioskQuestion = AskingButton["fields"][number];

// What a checked sign-in saves, beyond what the request names.
interface Checked {
  button: AskingButton;
  setupButton: SetupButton;
  // Each answer with the question it answers, in the button's order.
  answers: { answer: KioskAnswer; field: KioskQuestion; position: number }[];
  host: { personId: number } | { departmentId: number } | null;
  hostName: string | null;
  courier: { id: number; name: string } | null;
}

// The published setup's button, and the configuration's, for the visitor's
// choice: refused unless the configuration offers it and it asks questions.
function chosenButton(
  config: KioskConfig,
  setup: SiteSetup,
  buttonId: number,
): { button: AskingButton; setupButton: SetupButton } {
  const button = config.buttons.find((b) => b.id === buttonId);
  const setupButton = setup.buttons.find((b) => b.id === buttonId);
  if (button === undefined || setupButton === undefined) {
    throw refusal([
      {
        path: "buttonId",
        rule: "button_not_found",
        sentence:
          "That button isn't on this kiosk any more. Go back to the start and choose again.",
      },
    ]);
  }
  if (button.type === "SIGN_OUT") {
    throw refusal([
      {
        path: "buttonId",
        rule: "sign_out_button",
        sentence: "The sign-out button signs visitors out, not in.",
      },
    ]);
  }
  return { button, setupButton };
}

// Every rule a sign-in breaks against its button (brief 3, section 4), in
// the order of its answers, then the questions left unanswered.
async function checkSignIn(
  tx: DatabaseClient,
  config: KioskConfig,
  setup: SiteSetup,
  request: KioskSignInRequest,
): Promise<Checked> {
  const { button, setupButton } = chosenButton(config, setup, request.buttonId);
  const problems: Problem[] = [];
  const problem = (path: (string | number)[], rule: string, sentence: string) =>
    problems.push({ path: pathText(path), rule, sentence });

  const answers: Checked["answers"] = [];
  let host: Checked["host"] = null;
  let hostName: string | null = null;
  let hostAt = -1;
  let courier: KioskCourier | null = null;

  for (const [i, answer] of request.answers.entries()) {
    const position = button.fields.findIndex((f) => f.id === answer.fieldId);
    const field = button.fields[position];
    if (field === undefined) {
      problem(
        ["answers", i, "fieldId"],
        "question_not_found",
        "One of the answers is to a question this button doesn't ask. Go back to the start and try again.",
      );
      continue;
    }
    if (answer.type !== field.type) {
      problem(
        ["answers", i, "type"],
        "answer_wrong_type",
        `The answer to "${field.title}" isn't the kind that question takes.`,
      );
      continue;
    }
    if (answers.some((a) => a.field.id === field.id)) {
      problem(
        ["answers", i, "fieldId"],
        "answered_twice",
        `"${field.title}" is answered twice.`,
      );
      continue;
    }

    if (answer.type === "CHOICE" && field.type === "CHOICE") {
      if (!field.options.includes(answer.value)) {
        problem(
          ["answers", i, "value"],
          "not_an_option",
          `The answer to "${field.title}" isn't one of its options.`,
        );
        continue;
      }
    } else if (answer.type === "COURIER") {
      const picked =
        button.type === "DELIVERY"
          ? button.couriers.find((c) => c.id === answer.courierId)
          : undefined;
      if (picked === undefined) {
        problem(
          ["answers", i, "courierId"],
          "courier_not_found",
          "That courier isn't on this kiosk any more. Go back and choose again.",
        );
        continue;
      }
      courier = picked;
    } else if (answer.type === "HOST") {
      const found = await checkedHost(tx, config, button, answer.host);
      if ("rule" in found) {
        problem(["answers", i, "host"], found.rule, found.sentence);
        continue;
      }
      host = found.host;
      hostName = found.name;
      hostAt = i;
    }
    answers.push({ answer, field, position });
  }

  // Who a delivery goes to follows its courier (D66): the HOST question is
  // asked exactly when the courier goes to the person picked. A delivery
  // always names its courier, whatever its question says, as no one could
  // be told without one.
  const required = (field: KioskQuestion): boolean => {
    if (button.type === "DELIVERY") {
      if (field.type === "COURIER") return true;
      if (field.type === "HOST") return courier?.routing === "RECIPIENT";
    }
    return field.required;
  };
  const answered = new Set(answers.map((a) => a.field.id));
  for (const field of button.fields) {
    if (!answered.has(field.id) && required(field)) {
      problem(
        ["answers"],
        "answer_required",
        `"${field.title}" needs an answer.`,
      );
    }
  }
  if (
    button.type === "DELIVERY" &&
    courier?.routing === "DISPATCH" &&
    hostAt >= 0
  ) {
    problem(
      ["answers", hostAt, "host"],
      "host_not_asked",
      "This courier's deliveries go to the people this button tells, so no one is picked.",
    );
  }

  if (problems.length > 0) throw refusal(problems);
  answers.sort((a, b) => a.position - b.position);
  return {
    button,
    setupButton,
    answers,
    host,
    hostName,
    courier: courier === null ? null : { id: courier.id, name: courier.name },
  };
}

// A host the visitor picked, if the button's scope allows it and the kiosk
// offers it: an active person, or a department on the configuration (active
// in HRT and not hidden at this site).
async function checkedHost(
  tx: DatabaseClient,
  config: KioskConfig,
  button: AskingButton,
  pick: Extract<KioskAnswer, { type: "HOST" }>["host"],
): Promise<
  | { host: NonNullable<Checked["host"]>; name: string }
  | { rule: string; sentence: string }
> {
  const scope =
    button.type === "CHECK_IN" || button.type === "DELIVERY"
      ? button.hostScope
      : undefined;
  const allowed =
    pick.kind === "PERSON"
      ? scope === "PEOPLE" || scope === "BOTH"
      : scope === "DEPARTMENTS" || scope === "BOTH";
  if (!allowed) {
    return {
      rule: "host_not_in_scope",
      sentence:
        pick.kind === "PERSON"
          ? "This button asks for a department, not a person."
          : "This button asks for a person, not a department.",
    };
  }
  const gone = {
    rule: "host_not_found",
    sentence: "We can't find who you picked any more. Search again.",
  };
  if (pick.kind === "DEPARTMENT") {
    const department = config.departments.find(
      (d) => d.id === pick.departmentId,
    );
    return department === undefined
      ? gone
      : { host: { departmentId: department.id }, name: department.name };
  }
  const person = await tx.person.findUnique({
    where: { id: pick.personId },
    select: { firstName: true, lastName: true, isActive: true },
  });
  return person?.isActive
    ? {
        host: { personId: pick.personId },
        name: `${person.firstName} ${person.lastName}`,
      }
    : gone;
}

// An answer as VisitAnswer keeps it: text as typed, an email lowercased,
// yes or no as "yes" or "no", a number in JavaScript's own form, a date as
// YYYY-MM-DD, and a host or courier by name as it was. A photo is kept as
// the visit's own (photoFileId), so it has no answer row: null.
function storedValue(answer: KioskAnswer, checked: Checked): string | null {
  switch (answer.type) {
    case "PHOTO":
      return null;
    case "YES_NO":
      return answer.value ? "yes" : "no";
    case "NUMBER":
      return String(answer.value);
    case "HOST":
      return checked.hostName ?? "";
    case "COURIER":
      return checked.courier?.name ?? "";
    default:
      return answer.value;
  }
}

function nextEndOfDayIn(
  local: Temporal.ZonedDateTime,
  endOfDaySignOut: string,
): Temporal.ZonedDateTime {
  const [hour, minute] = endOfDaySignOut.split(":").map(Number);
  const today = local.startOfDay().with({ hour, minute });
  return Temporal.ZonedDateTime.compare(today, local) > 0
    ? today
    : local.add({ days: 1 }).startOfDay().with({ hour, minute });
}

// The site's next end-of-day sign-out after a moment.
export function nextEndOfDay(
  at: Date,
  site: Pick<SiteSetup["settings"], "timezone" | "endOfDaySignOut">,
): Date {
  const local = Temporal.Instant.fromEpochMilliseconds(
    at.getTime(),
  ).toZonedDateTimeISO(site.timezone);
  return new Date(
    nextEndOfDayIn(local, site.endOfDaySignOut).epochMilliseconds,
  );
}

// When a visit's window ends (D79): the button's default length from now if
// it sets one; otherwise the site's working day end if that's still to come
// before the next end-of-day sign-out; otherwise that sign-out. Times of
// day are in the site's zone; on a daylight saving change, a time that
// doesn't exist that day moves forward by the hour skipped.
export function expectedOutAt(
  now: Date,
  defaultVisitMinutes: number | null,
  site: Pick<
    SiteSetup["settings"],
    "timezone" | "workdayEndsAt" | "endOfDaySignOut"
  >,
): Date {
  if (defaultVisitMinutes !== null) {
    return new Date(now.getTime() + defaultVisitMinutes * 60_000);
  }
  const local = Temporal.Instant.fromEpochMilliseconds(
    now.getTime(),
  ).toZonedDateTimeISO(site.timezone);
  const today = (time: string) => {
    const [hour, minute] = time.split(":").map(Number);
    return local.startOfDay().with({ hour, minute });
  };
  const after = (a: Temporal.ZonedDateTime, b: Temporal.ZonedDateTime) =>
    Temporal.ZonedDateTime.compare(a, b) > 0;

  const endOfDay = nextEndOfDayIn(local, site.endOfDaySignOut);
  if (site.workdayEndsAt !== null) {
    const workdayEnd = today(site.workdayEndsAt);
    if (after(workdayEnd, local) && after(endOfDay, workdayEnd)) {
      return new Date(workdayEnd.epochMilliseconds);
    }
  }
  return new Date(endOfDay.epochMilliseconds);
}

// The ids a visit can link to: those in the published setup that still
// exist on the same button (D68). Ids aren't reused while their row exists,
// but one deleted can be, so a link is kept only to the same button's row.
async function liveLinks(
  tx: DatabaseClient,
  siteId: number,
  checked: Checked,
): Promise<{
  buttonId: number | null;
  fieldIds: Set<number>;
  courierId: number | null;
}> {
  const buttonId = checked.button.id;
  const button = await tx.button.findFirst({
    where: { id: buttonId, siteId },
    select: {
      fields: { select: { id: true } },
      couriers: { select: { id: true } },
    },
  });
  if (button === null) {
    return { buttonId: null, fieldIds: new Set(), courierId: null };
  }
  const courierId = checked.courier?.id ?? null;
  return {
    buttonId,
    fieldIds: new Set(button.fields.map((f) => f.id)),
    courierId:
      courierId !== null && button.couriers.some((c) => c.id === courierId)
        ? courierId
        : null,
  };
}

// The returning-visitor record (D64), when the button remembers visitors
// and the visitor gave their email: their latest answers and photo, kept
// the site's returningVisitorDays from this visit. A new photo replaces the
// last, and when it was taken is kept (D83); a sign-in without one keeps
// it. A record past its deleteAfter that brief 7's job hasn't deleted yet
// starts again, as if new, without its photo. Gives the record's id, for
// the visit.
async function rememberVisitor(
  tx: DatabaseClient,
  siteId: number,
  returningVisitorDays: number,
  answerOf: (type: FieldType) => KioskAnswer | undefined,
  photoFileId: number | null,
  // Whether the photo was taken now, rather than kept from last time.
  photoTaken: boolean,
  now: Date,
): Promise<number | null> {
  const email = answerOf("EMAIL");
  if (email?.type !== "EMAIL") return null;
  const name = answerOf("FULL_NAME");
  const company = answerOf("COMPANY");
  const phone = answerOf("PHONE");
  const latest = {
    fullName: name?.type === "FULL_NAME" ? name.value : "",
    company: company?.type === "COMPANY" ? company.value : null,
    phone: phone?.type === "PHONE" ? phone.value : null,
    lastVisitAt: now,
    deleteAfter: new Date(now.getTime() + returningVisitorDays * DAY_MS),
  };

  const known = await tx.visitor.findUnique({
    where: { siteId_email: { siteId, email: email.value } },
    select: { id: true, lastPhotoFileId: true, deleteAfter: true },
  });
  if (known === null) {
    const created = await tx.visitor.create({
      data: {
        siteId,
        email: email.value,
        ...latest,
        lastPhotoFileId: photoFileId,
        lastPhotoTakenAt: photoTaken ? now : null,
        firstVisitAt: now,
      },
      select: { id: true },
    });
    return created.id;
  }
  const forgotten = known.deleteAfter.getTime() <= now.getTime();
  await tx.visitor.update({
    where: { id: known.id },
    data: {
      ...latest,
      lastPhotoFileId: forgotten
        ? photoFileId
        : (photoFileId ?? known.lastPhotoFileId),
      ...(photoTaken
        ? { lastPhotoTakenAt: now }
        : forgotten
          ? { lastPhotoTakenAt: null }
          : {}),
      ...(forgotten ? { firstVisitAt: now } : {}),
    },
  });
  return known.id;
}

// A returning visitor's photo from last time, when the sign-in asks to use
// it ("Use this photo", D64): the one the confirmation gave for the email
// answered, while it's still kept. Its retention runs from when it was
// taken, however often it's used. Refused when the button doesn't remember
// visitors, no email was given, or the photo has gone, so the kiosk asks
// for a new one. Null when the sign-in doesn't ask for it.
async function keptPhotoId(
  tx: DatabaseClient,
  filesDir: string,
  siteId: number,
  request: KioskSignInRequest,
  checked: Checked,
  now: Date,
): Promise<number | null> {
  const at = request.answers.findIndex(
    (a) => a.type === "PHOTO" && a.photo.kind === "KEPT",
  );
  if (at < 0) return null;
  const email = checked.answers.find((a) => a.answer.type === "EMAIL")?.answer;
  const visitor =
    checked.button.returningVisitors && email?.type === "EMAIL"
      ? await tx.visitor.findFirst({
          where: { siteId, email: email.value, deleteAfter: { gt: now } },
          select: { lastPhotoFileId: true },
        })
      : null;
  const photo =
    visitor === null
      ? null
      : await keptPhoto(tx, filesDir, visitor.lastPhotoFileId, now);
  if (photo === null) {
    throw refusal([
      {
        path: pathText(["answers", at, "photo"]),
        rule: "photo_expired",
        sentence:
          "We have your details from your last visit, but your photo has expired. Please take another.",
      },
    ]);
  }
  return photo.id;
}

// What the Thanks screen is told, from the visit and the arrival emails
// queued for it (D94): the one person's first name, or none when several
// were told or nobody.
const ANSWER_SELECT = {
  id: true,
  hostName: true,
  buttonLabel: true,
  notifications: {
    where: { kind: "ARRIVAL" },
    select: { person: { select: { firstName: true } } },
  },
} as const;

const toAnswer = (visit: {
  id: number;
  hostName: string | null;
  buttonLabel: string;
  notifications: { person: { firstName: string } | null }[];
}): KioskSignIn => ({
  visitId: visit.id,
  hostName: visit.hostName ?? visit.buttonLabel,
  toldCount: visit.notifications.length,
  toldFirstName:
    visit.notifications.length === 1
      ? (visit.notifications[0]?.person?.firstName ?? null)
      : null,
});

// What a sign-in did: the kiosk's answer, and for whoever sends the emails,
// whether it made a visit (a repeat makes none) and whether that visit
// reached nobody.
export interface SignInOutcome {
  answer: KioskSignIn;
  repeated: boolean;
  reachedNobody: boolean;
}

const repeatOf = (answer: KioskSignIn): SignInOutcome => ({
  answer,
  repeated: true,
  reachedNobody: false,
});

// The visit an earlier request with this sign-in key made, if any (D76).
async function earlierSignIn(
  client: DatabaseClient,
  deviceId: number,
  signInKey: string,
): Promise<KioskSignIn | null> {
  const earlier = await client.visit.findUnique({
    where: {
      signInDeviceId_signInKey: { signInDeviceId: deviceId, signInKey },
    },
    select: ANSWER_SELECT,
  });
  return earlier === null ? null : toAnswer(earlier);
}

// A sign-in that turned out to repeat an earlier one, thrown to roll back
// the transaction holding a photo stored for it.
class RepeatedSignIn extends Error {
  constructor(readonly answer: KioskSignIn) {
    super("repeated sign-in");
  }
}

interface Device {
  id: number;
  siteId: number;
}

// Signs a visitor in at a device's site (E2, E3, E4): checks the sign-in
// against the published setup, then writes the visit, its answers, the
// returning-visitor record and its arrival emails (brief 4, C2) in one
// transaction, so a sign-in that commits is never left untold and one that's
// refused tells nobody. A photo is re-encoded first and stored in the same
// transaction (withStoredPhoto), so a sign-in refused for any reason
// leaves no file. A delivery is DELIVERED, never signed in (D82). A sign-in key the
// device has used before gives that visit's answer and changes nothing
// (D76), and a repeat with a photo stores none.
export async function signInVisitor(
  db: Database,
  filesDir: string,
  device: Device,
  request: KioskSignInRequest,
  version: number,
  now = new Date(),
): Promise<SignInOutcome> {
  const photoAt = request.answers.findIndex((a) => a.type === "PHOTO");
  const photo = request.answers[photoAt];
  if (photo?.type !== "PHOTO" || photo.photo.kind === "KEPT") {
    return db.$transaction((tx) =>
      signIn(tx, filesDir, device, request, version, null, now),
    );
  }

  const earlier = await earlierSignIn(db, device.id, request.signInKey);
  if (earlier !== null) return repeatOf(earlier);
  const path = `answers[${String(photoAt)}].photo.jpeg`;
  const jpeg = await reencodePhoto(decodePhoto(photo.photo.jpeg, path), path);
  try {
    return await withStoredPhoto(
      db,
      filesDir,
      jpeg,
      async (tx, photoFileId) => {
        const result = await signIn(
          tx,
          filesDir,
          device,
          request,
          version,
          photoFileId,
          now,
        );
        // Another request with the key got in first.
        if (result.repeated) throw new RepeatedSignIn(result.answer);
        return result;
      },
      now,
    );
  } catch (error) {
    if (error instanceof RepeatedSignIn) return repeatOf(error.answer);
    throw error;
  }
}

// One sign-in, within the caller's transaction, with a photo just taken
// already stored. A returning visitor's kept photo is found here, once the
// sign-in is checked. `repeated` when the key was used before.
async function signIn(
  tx: DatabaseClient,
  filesDir: string,
  device: Device,
  request: KioskSignInRequest,
  version: number,
  takenPhotoId: number | null,
  now: Date,
): Promise<SignInOutcome> {
  const earlier = await earlierSignIn(tx, device.id, request.signInKey);
  if (earlier !== null) return repeatOf(earlier);

  const published = await publishedSetup(tx, device.siteId);
  if (published === null) throw new HttpError("not_found", NOT_PUBLISHED);
  const departments = await kioskDepartments(
    tx,
    await siteLocationId(tx, device.siteId),
  );
  const config = buildKioskConfig(
    publishedKioskSetup(published.setup, departments, NOT_SHOWN),
    version,
  );
  const checked = await checkSignIn(tx, config, published.setup, request);
  const { button, setupButton } = checked;
  const links = await liveLinks(tx, device.siteId, checked);
  const retentionDays = await readNumberSetting(tx, "VISIT_RETENTION_DAYS");

  const answerOf = (type: FieldType) =>
    checked.answers.find((a) => a.answer.type === type)?.answer;
  const photoFileId =
    takenPhotoId ??
    (await keptPhotoId(tx, filesDir, device.siteId, request, checked, now));
  const name = answerOf("FULL_NAME");
  const company = answerOf("COMPANY");
  const isDelivery = button.type === "DELIVERY";
  const visitorId = button.returningVisitors
    ? await rememberVisitor(
        tx,
        device.siteId,
        published.setup.settings.returningVisitorDays,
        answerOf,
        photoFileId,
        takenPhotoId !== null,
        now,
      )
    : null;

  const data: Prisma.VisitUncheckedCreateInput = {
    siteId: device.siteId,
    buttonId: links.buttonId,
    buttonName: setupButton.internalName,
    buttonLabel: setupButton.label,
    buttonType: button.type,
    // Sign-in and notify buttons ask for the full name, required; a
    // delivery may not ask it (D87), and is saved without one.
    visitorName: name?.type === "FULL_NAME" ? name.value : "",
    visitorCompany: company?.type === "COMPANY" ? company.value : null,
    hostPersonId:
      checked.host !== null && "personId" in checked.host
        ? checked.host.personId
        : null,
    hostDepartmentId:
      checked.host !== null && "departmentId" in checked.host
        ? checked.host.departmentId
        : null,
    hostName: checked.hostName,
    deliveryCompanyId: links.courierId,
    courierName: checked.courier?.name ?? null,
    photoFileId,
    visitorId,
    // Couriers don't sign in (D82): a delivery is recorded, never on site.
    status: isDelivery ? "DELIVERED" : "SIGNED_IN",
    signedInAt: now,
    signInDeviceId: device.id,
    signInKey: request.signInKey,
    expectedOutAt: isDelivery
      ? null
      : expectedOutAt(
          now,
          setupButton.defaultVisitMinutes,
          published.setup.settings,
        ),
    deleteAfter: new Date(now.getTime() + retentionDays * DAY_MS),
    answers: {
      create: checked.answers.flatMap(({ answer, field, position }) => {
        const value = storedValue(answer, checked);
        return value === null
          ? []
          : [
              {
                fieldId: links.fieldIds.has(field.id) ? field.id : null,
                fieldType: field.type,
                title: field.title,
                position,
                value,
              },
            ];
      }),
    },
  };
  const { id } = await tx.visit.create({ data, select: { id: true } });

  // Who to tell, from the setup as published and who is away now (D88),
  // each an email for the outbox (D98).
  const route = await routeVisit(
    tx,
    {
      siteId: device.siteId,
      buttonId: links.buttonId,
      buttonType: button.type,
      hostPersonId: data.hostPersonId ?? null,
      hostDepartmentId: data.hostDepartmentId ?? null,
      deliveryCompanyId: links.courierId,
    },
    now,
  );
  await tx.notification.createMany({
    data: route.recipients.map((recipient) => ({
      kind: "ARRIVAL" as const,
      visitId: id,
      personId: recipient.personId,
      toEmail: recipient.email,
      routeNote: recipient.routeNote,
      createdAt: now,
      nextAttemptAt: now,
    })),
  });

  const visit = await tx.visit.findUniqueOrThrow({
    where: { id },
    select: ANSWER_SELECT,
  });
  return {
    answer: toAnswer(visit),
    repeated: false,
    reachedNobody: route.recipients.length === 0,
  };
}
