import { z } from "zod";
import {
  ButtonType,
  CourierRouting,
  FieldType,
  HostScope,
  IconPreset,
  RecipientRole,
} from "./kiosk-enums.js";
import { PersonSummary } from "./person.js";
import { plainText } from "./shared.js";

// A button as an admin saves it: whole, with its questions, couriers and
// recipients (brief 2's commit map, question 1). Lists are in the order
// they're shown; positions come from it. A question or courier sent with
// its id keeps it, one without is new, and one left out is deleted.
//
// The shape is one flat object for every type, so each rule can name the
// field it's about. The rules (brief 2, section 4) are checked together by
// buttonProblems(), which gives every rule broken. Rules that need the
// database (the people exist; the ids are this button's) are the API's.

// The length limits on a button's text, in characters, after trimming.
export const BUTTON_TEXT_LIMITS = {
  internalName: 60,
  label: 40,
  description: 80,
  thanksHeader: 60,
  thanksBody: 300,
  deliveryDirections: 500,
  fieldTitle: 120,
  placeholder: 80,
  option: 60,
  courierName: 40,
  jobTitle: 120,
} as const;

export const BUTTON_LIST_LIMITS = {
  fields: 20,
  options: 20,
  couriers: 30,
  recipients: 50,
} as const;

const id = z.number().int().positive();

// Nullable enums, written inline rather than as their named schema, which
// mustn't be nullable (swift-rules.ts).
const NullableIconPreset = z.enum(IconPreset.options).nullable();
const NullableHostScope = z.enum(HostScope.options).nullable();

export const ButtonFieldInput = z
  .strictObject({
    id: id.optional().describe("Left out for a new question"),
    type: FieldType,
    title: plainText({ max: BUTTON_TEXT_LIMITS.fieldTitle })
      .min(1)
      .describe("The question"),
    placeholder: plainText({ max: BUTTON_TEXT_LIMITS.placeholder }).nullable(),
    required: z.boolean(),
    options: z
      .array(plainText({ max: BUTTON_TEXT_LIMITS.option }).min(1))
      .max(BUTTON_LIST_LIMITS.options)
      .optional()
      .describe("CHOICE only: the answers to pick from, in order"),
    isActive: z
      .boolean()
      .default(true)
      .describe(
        "Off: kept on the button but not asked, and counted by no rule (D67). On if left out",
      ),
  })
  .meta({ id: "ButtonFieldInput" });
export type ButtonFieldInput = z.infer<typeof ButtonFieldInput>;

export const CourierInput = z
  .strictObject({
    id: id.optional().describe("Left out for a new courier"),
    name: plainText({ max: BUTTON_TEXT_LIMITS.courierName }).min(1),
    routing: CourierRouting,
    isActive: z.boolean(),
    logoImageId: id
      .nullable()
      .optional()
      .describe(
        "Its logo on the kiosk: a COURIER_LOGO image from POST /api/images; null or left out for none",
      ),
  })
  .meta({ id: "CourierInput" });
export type CourierInput = z.infer<typeof CourierInput>;

// Who a button tells (D85): a person, a department's HRT managers based at
// the button's site (D86), or everyone active at the button's site with an
// HRT job title.
export const PersonRecipientInput = z
  .strictObject({
    kind: z.literal("PERSON"),
    personId: id,
    role: RecipientRole,
  })
  .meta({ id: "PersonRecipientInput" });

export const DepartmentRecipientInput = z
  .strictObject({
    kind: z.literal("DEPARTMENT_MANAGERS"),
    departmentId: id.describe(
      "Its HRT managers based at the button's site are told, all of them (D86)",
    ),
    role: RecipientRole,
  })
  .meta({ id: "DepartmentRecipientInput" });

export const JobTitleRecipientInput = z
  .strictObject({
    kind: z.literal("JOB_TITLE"),
    jobTitle: plainText({ max: BUTTON_TEXT_LIMITS.jobTitle })
      .min(1)
      .describe(
        "As HRT has it, case ignored: everyone active at the button's site with it is told",
      ),
    role: RecipientRole,
  })
  .meta({ id: "JobTitleRecipientInput" });

export const RecipientInput = z
  .discriminatedUnion("kind", [
    PersonRecipientInput,
    DepartmentRecipientInput,
    JobTitleRecipientInput,
  ])
  .meta({ id: "RecipientInput" });
export type RecipientInput = z.infer<typeof RecipientInput>;

// What a recipient stands for, the same however it's written: for telling
// one listed twice apart.
export const recipientKey = (recipient: RecipientInput): string => {
  switch (recipient.kind) {
    case "PERSON":
      return `PERSON ${String(recipient.personId)}`;
    case "DEPARTMENT_MANAGERS":
      return `DEPARTMENT_MANAGERS ${String(recipient.departmentId)}`;
    case "JOB_TITLE":
      return `JOB_TITLE ${recipient.jobTitle.toLocaleLowerCase("en-AU")}`;
  }
};

export const ButtonInput = z.strictObject({
  type: ButtonType,
  internalName: plainText({ max: BUTTON_TEXT_LIMITS.internalName })
    .min(1)
    .describe("Shown in the visit log and exports; never on the kiosk"),
  label: plainText({ max: BUTTON_TEXT_LIMITS.label }).min(1),
  description: plainText({ max: BUTTON_TEXT_LIMITS.description })
    .nullable()
    .describe("The line under the label; required but on SIGN_OUT (D60)"),
  iconPreset: NullableIconPreset,
  hostScope: NullableHostScope.describe("CHECK_IN only"),
  defaultVisitMinutes: z
    .number()
    .int()
    .min(5)
    .max(1440)
    .nullable()
    .describe(
      "Pre-fills the host's visit window; null signs out at the end of the day",
    ),
  thanksHeader: plainText({ max: BUTTON_TEXT_LIMITS.thanksHeader }).min(1),
  thanksBody: plainText({
    max: BUTTON_TEXT_LIMITS.thanksBody,
    multiline: true,
  }).min(1),
  returningVisitors: z.boolean(),
  deliveryDirections: plainText({
    max: BUTTON_TEXT_LIMITS.deliveryDirections,
    multiline: true,
  })
    .nullable()
    .describe("DELIVERY only: shown to drivers before anyone is told"),
  directionsImageId: id
    .nullable()
    .optional()
    .describe(
      "DELIVERY only: a photo with the directions, a DIRECTIONS_PHOTO image from POST /api/images; null or left out for none",
    ),
  fields: z.array(ButtonFieldInput).max(BUTTON_LIST_LIMITS.fields),
  couriers: z
    .array(CourierInput)
    .max(BUTTON_LIST_LIMITS.couriers)
    .describe("DELIVERY only"),
  recipients: z.array(RecipientInput).max(BUTTON_LIST_LIMITS.recipients),
});
export type ButtonInput = z.infer<typeof ButtonInput>;

// One broken rule: where it is, its stable name, and a sentence for people.
export interface ButtonProblem {
  path: (string | number)[];
  rule: string;
  message: string;
}

// Field types a button may ask more than once (brief 2, section 4). The
// rest identify the visitor or the visit, so they come once.
export const REPEATABLE_FIELDS: ReadonlySet<FieldType> = new Set([
  "TEXT",
  "YES_NO",
  "CHOICE",
  "NUMBER",
  "DATE",
]);

const label = (type: ButtonType) =>
  ({
    CHECK_IN: "A sign-in button",
    NOTIFY: "A notify button",
    DELIVERY: "A delivery button",
    SIGN_OUT: "A sign-out button",
  })[type];

// Every rule a button breaks, in the order of brief 2's section 4, then the
// rules each list's items break, in order.
export function buttonProblems(button: ButtonInput): ButtonProblem[] {
  const problems: ButtonProblem[] = [];
  const add = (path: ButtonProblem["path"], rule: string, message: string) =>
    problems.push({ path, rule, message });
  const { type, fields } = button;
  // The rules about what a button asks count only the questions that are on
  // (D67); each question's own shape is checked whether it's on or not.
  const asked = fields.flatMap((field, i) => (field.isActive ? [i] : []));
  const fieldsOfType = (fieldType: FieldType) =>
    asked.filter((i) => fields[i]?.type === fieldType);
  const activeCouriers = button.couriers.filter((c) => c.isActive);
  const hasRecipient = button.recipients.some((r) => r.role === "RECIPIENT");

  // CHECK_IN: a HOST question and who it searches.
  if (type === "CHECK_IN") {
    if (button.hostScope === null) {
      add(
        ["hostScope"],
        "check_in_needs_host_scope",
        "A sign-in button needs to say whether visitors pick a person, a department or either.",
      );
    }
    if (fieldsOfType("HOST").length === 0) {
      add(
        ["fields"],
        "check_in_needs_host_question",
        'A sign-in button needs a "Who are you here to see?" question.',
      );
    }
  } else if (type === "DELIVERY") {
    // DELIVERY: a HOST question for the couriers that go to the person
    // picked (D66), and who it searches. The kiosk asks it only after such a
    // courier.
    const hostQuestions = fieldsOfType("HOST");
    if (hostQuestions.length > 0 && button.hostScope === null) {
      add(
        ["hostScope"],
        "host_question_needs_scope",
        'The "Who are you here to see?" question needs to say whether drivers pick a person, a department or either.',
      );
    }
    if (
      hostQuestions.length === 0 &&
      activeCouriers.some((c) => c.routing === "RECIPIENT")
    ) {
      add(
        ["fields"],
        "recipient_courier_needs_host_question",
        'A courier goes to the person picked, so the button needs a "Who are you here to see?" question.',
      );
    }
    // The kiosk asks who it's for once the courier is picked, and a sign-in
    // can't go without either when asked (brief 6, lead 8), so both are
    // required, and the courier comes first.
    const courierQuestions = fieldsOfType("COURIER");
    for (const i of courierQuestions) {
      if (!fields[i]?.required) {
        add(
          ["fields", i, "required"],
          "courier_required",
          "The courier question is always required.",
        );
      }
    }
    for (const i of hostQuestions) {
      if (!fields[i]?.required) {
        add(
          ["fields", i, "required"],
          "delivery_host_required",
          'On a delivery, "Who are you here to see?" is always required: it\'s asked only after a courier that goes to the person picked.',
        );
      }
      const courierAt = courierQuestions[0];
      if (courierAt !== undefined && i < courierAt) {
        add(
          ["fields", i, "type"],
          "host_comes_after_courier",
          'On a delivery, "Who are you here to see?" comes after the courier question.',
        );
      }
    }
  } else {
    if (button.hostScope !== null) {
      add(
        ["hostScope"],
        "host_scope_only_on_check_in_or_delivery",
        "Only a sign-in or delivery button asks who the visitor is here to see.",
      );
    }
    for (const i of fieldsOfType("HOST")) {
      add(
        ["fields", i, "type"],
        "host_question_only_on_check_in_or_delivery",
        `${label(type)} can't ask who the visitor is here to see. Use a sign-in or delivery button.`,
      );
    }
  }

  // DELIVERY: a COURIER question, couriers to pick, and directions.
  if (type === "DELIVERY") {
    if (fieldsOfType("COURIER").length === 0) {
      add(
        ["fields"],
        "delivery_needs_courier_question",
        "A delivery button needs a question asking for the courier.",
      );
    }
    if (activeCouriers.length === 0) {
      add(
        ["couriers"],
        "delivery_needs_a_courier",
        "A delivery button needs at least one courier that's on.",
      );
    }
  } else {
    for (const i of fieldsOfType("COURIER")) {
      add(
        ["fields", i, "type"],
        "courier_question_only_on_delivery",
        `${label(type)} can't ask for a courier. Use a delivery button.`,
      );
    }
    if (button.couriers.length > 0) {
      add(
        ["couriers"],
        "couriers_only_on_delivery",
        "Only a delivery button has couriers.",
      );
    }
    if (button.deliveryDirections !== null) {
      add(
        ["deliveryDirections"],
        "directions_only_on_delivery",
        "Only a delivery button has directions for drivers.",
      );
    }
    if ((button.directionsImageId ?? null) !== null) {
      add(
        ["directionsImageId"],
        "directions_only_on_delivery",
        "Only a delivery button has a photo with its directions.",
      );
    }
  }

  // Someone is always told.
  if (type === "NOTIFY" && !hasRecipient) {
    add(
      ["recipients"],
      "notify_needs_a_recipient",
      "A notify button needs at least one person to tell.",
    );
  }
  if (
    type === "DELIVERY" &&
    !hasRecipient &&
    activeCouriers.some((c) => c.routing === "DISPATCH")
  ) {
    add(
      ["recipients"],
      "dispatch_needs_a_recipient",
      "A courier goes to dispatch, so the button needs at least one person to tell.",
    );
  }
  if (type === "CHECK_IN" || type === "SIGN_OUT") {
    button.recipients.forEach((recipient, i) => {
      if (recipient.role === "RECIPIENT") {
        add(
          ["recipients", i, "role"],
          "recipients_only_on_notify_or_delivery",
          `${label(type)} has no fixed people to tell; only a fallback group.`,
        );
      }
    });
  }

  // SIGN_OUT asks nothing: its screen is fixed.
  if (type === "SIGN_OUT") {
    if (asked.length > 0) {
      add(
        ["fields"],
        "sign_out_asks_nothing",
        "A sign-out button can't ask questions.",
      );
    }
    if (button.returningVisitors) {
      add(
        ["returningVisitors"],
        "sign_out_asks_nothing",
        "A sign-out button asks nothing, so it can't recognise returning visitors.",
      );
    }
    button.recipients.forEach((recipient, i) => {
      if (recipient.role === "FALLBACK") {
        add(
          ["recipients", i, "role"],
          "sign_out_tells_nobody",
          "A sign-out button tells nobody, so it has no fallback group.",
        );
      }
    });
  } else {
    // Every other button: a description (D60), and the visitor's name, but
    // a delivery: nothing is needed from a driver (D87).
    if (button.description === null || button.description === "") {
      add(
        ["description"],
        "description_required",
        "Add a line saying when to use this button: visitors use it to choose.",
      );
    }
    const fullNames = fieldsOfType("FULL_NAME");
    if (fullNames.length === 0 && type !== "DELIVERY") {
      add(
        ["fields"],
        "needs_full_name_question",
        "Every sign-in and notify button asks for the visitor's full name.",
      );
    }
    for (const i of fullNames) {
      if (!fields[i]?.required) {
        add(
          ["fields", i, "required"],
          "full_name_required",
          "The full name question is always required.",
        );
      }
    }
    // Returning visitors are found by email, so it's asked first.
    if (button.returningVisitors) {
      const emails = fieldsOfType("EMAIL");
      if (emails.length === 0) {
        add(
          ["returningVisitors"],
          "returning_visitors_need_email",
          "Recognising returning visitors needs an email question.",
        );
      } else if (emails[0] !== asked[0]) {
        add(
          ["fields", emails[0] ?? 0, "type"],
          "email_comes_first",
          "With returning visitors on, the email question comes first.",
        );
      }
    }
  }

  // Each question.
  const seen = new Set<FieldType>();
  fields.forEach((field, i) => {
    if (field.type === "CHOICE") {
      if ((field.options?.length ?? 0) < 2) {
        add(
          ["fields", i, "options"],
          "choice_needs_two_options",
          "A choice question needs at least two answers to pick from.",
        );
      }
    } else if (field.options !== undefined) {
      add(
        ["fields", i, "options"],
        "options_only_on_choice",
        "Only a choice question has answers to pick from.",
      );
    }
    if (field.isActive && !REPEATABLE_FIELDS.has(field.type)) {
      if (seen.has(field.type)) {
        add(
          ["fields", i, "type"],
          "question_asked_twice",
          "This question is already on the button: it can only be asked once.",
        );
      }
      seen.add(field.type);
    }
  });

  // Each id once, and each recipient once in each role.
  const repeated = <T>(items: T[], key: (item: T) => unknown) => {
    const keys = new Set<unknown>();
    return items.flatMap((item, i) => {
      const k = key(item);
      if (k === undefined) return [];
      if (keys.has(k)) return [i];
      keys.add(k);
      return [];
    });
  };
  for (const i of repeated(fields, (f) => f.id)) {
    add(["fields", i, "id"], "listed_twice", "This question is listed twice.");
  }
  for (const i of repeated(button.couriers, (c) => c.id)) {
    add(["couriers", i, "id"], "listed_twice", "This courier is listed twice.");
  }
  for (const i of repeated(
    button.recipients,
    (r) => `${recipientKey(r)} ${r.role}`,
  )) {
    const what = {
      PERSON: "person",
      DEPARTMENT_MANAGERS: "department",
      JOB_TITLE: "job title",
    }[button.recipients[i]?.kind ?? "PERSON"];
    add(
      ["recipients", i],
      "listed_twice",
      `This ${what} is already listed in that role.`,
    );
  }

  return problems;
}

// The body of POST /api/sites/:id/buttons and PUT /api/buttons/:id: a whole
// button, refused with every rule it breaks.
export const SaveButtonRequest = ButtonInput.superRefine((button, ctx) => {
  for (const { path, rule, message } of buttonProblems(button)) {
    ctx.addIssue({ code: "custom", path, message, params: { rule } });
  }
}).meta({ id: "SaveButtonRequest" });
export type SaveButtonRequest = z.infer<typeof SaveButtonRequest>;

// A button as the dashboard reads it: the same fields, with ids, its place
// in the site's list, and who each recipient is.
export const ButtonField = z
  .object({
    id: z.number().int(),
    type: FieldType,
    title: z.string(),
    placeholder: z.string().nullable(),
    required: z.boolean(),
    options: z
      .array(z.string())
      .optional()
      .describe("CHOICE only: the answers to pick from, in order"),
    isActive: z
      .boolean()
      .describe("Off: kept on the button but not asked (D67)"),
  })
  .meta({ id: "ButtonField" });
export type ButtonField = z.infer<typeof ButtonField>;

export const Courier = z
  .object({
    id: z.number().int(),
    name: z.string(),
    routing: CourierRouting,
    isActive: z.boolean(),
    logoImageId: z
      .number()
      .int()
      .nullable()
      .describe("Its logo, fetched from /api/images/{id}; null for none"),
  })
  .meta({ id: "Courier" });
export type Courier = z.infer<typeof Courier>;

export const PersonButtonRecipient = z
  .object({
    kind: z.literal("PERSON"),
    role: RecipientRole,
    person: PersonSummary,
  })
  .meta({ id: "PersonButtonRecipient" });

export const RecipientDepartment = z
  .object({
    id: z.number().int(),
    name: z.string(),
    isActive: z
      .boolean()
      .describe(
        "False once HRT no longer has it: still listed, flagged, until an admin removes it",
      ),
  })
  .meta({ id: "RecipientDepartment" });

export const DepartmentButtonRecipient = z
  .object({
    kind: z.literal("DEPARTMENT_MANAGERS"),
    role: RecipientRole,
    department: RecipientDepartment,
    managers: z
      .array(PersonSummary)
      .describe(
        "Its HRT managers based at the button's site now, by name: only they are told (D86). With none active, nobody is told: the dashboard warns, and HRT is where it's fixed",
      ),
  })
  .meta({ id: "DepartmentButtonRecipient" });

export const JobTitleButtonRecipient = z
  .object({
    kind: z.literal("JOB_TITLE"),
    role: RecipientRole,
    jobTitle: z.string(),
    people: z
      .array(PersonSummary)
      .describe(
        "Everyone active at the button's site with the title now, by name. With none, nobody is told: the dashboard warns",
      ),
  })
  .meta({ id: "JobTitleButtonRecipient" });

export const ButtonRecipient = z
  .discriminatedUnion("kind", [
    PersonButtonRecipient,
    DepartmentButtonRecipient,
    JobTitleButtonRecipient,
  ])
  .meta({ id: "ButtonRecipient" });
export type ButtonRecipient = z.infer<typeof ButtonRecipient>;

export const Button = z
  .object({
    id: z.number().int(),
    siteId: z.number().int(),
    type: ButtonType,
    internalName: z.string(),
    label: z.string(),
    description: z.string().nullable(),
    iconPreset: NullableIconPreset,
    position: z.number().int().describe("Its place in the site's list, from 0"),
    isActive: z.boolean().describe("Inactive buttons aren't on the kiosk"),
    hostScope: NullableHostScope,
    defaultVisitMinutes: z.number().int().nullable(),
    thanksHeader: z.string(),
    thanksBody: z.string(),
    returningVisitors: z.boolean(),
    deliveryDirections: z.string().nullable(),
    directionsImageId: z
      .number()
      .int()
      .nullable()
      .describe(
        "The directions' photo, fetched from /api/images/{id}; null for none",
      ),
    fields: z.array(ButtonField).describe("In the order they're asked"),
    couriers: z.array(Courier).describe("In the order they're shown"),
    recipients: z
      .array(ButtonRecipient)
      .describe(
        "Recipients, then the fallback group: in each, people, then departments, then job titles, each by name",
      ),
  })
  .meta({ id: "Button" });
export type Button = z.infer<typeof Button>;

// GET /api/sites/:id/buttons: the site's buttons in order, active or not.
export const ButtonList = z
  .object({ buttons: z.array(Button) })
  .meta({ id: "ButtonList" });
export type ButtonList = z.infer<typeof ButtonList>;

// PUT /api/sites/:id/buttons/order: every one of the site's buttons, active
// or not, in their new order. Positions become 0, 1, 2… in that order.
export const ReorderButtonsRequest = z
  .strictObject({
    buttonIds: z.array(id).min(1).max(100),
  })
  .superRefine(({ buttonIds }, ctx) => {
    const seen = new Set<number>();
    buttonIds.forEach((buttonId, i) => {
      if (seen.has(buttonId)) {
        ctx.addIssue({
          code: "custom",
          path: ["buttonIds", i],
          message: "This button is in the order twice.",
          params: { rule: "listed_twice" },
        });
      }
      seen.add(buttonId);
    });
  })
  .meta({ id: "ReorderButtonsRequest" });
export type ReorderButtonsRequest = z.infer<typeof ReorderButtonsRequest>;

// POST /api/buttons/:id/copy: the site the copy goes to, at the end of its
// list. The same site makes a duplicate.
export const CopyButtonRequest = z
  .strictObject({ siteId: id })
  .meta({ id: "CopyButtonRequest" });
export type CopyButtonRequest = z.infer<typeof CopyButtonRequest>;
