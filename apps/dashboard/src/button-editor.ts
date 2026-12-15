import {
  type Button,
  type ButtonFieldInput,
  type ButtonInput,
  type ButtonRecipient,
  type ButtonType,
  type CourierInput,
  type CourierRouting,
  type FieldType,
  type HostScope,
  type IconPreset,
  type PersonSummary,
  type RecipientInput,
  type RecipientRole,
  REPEATABLE_FIELDS,
  type SiteDepartment,
  type SitePerson,
} from "@nextreception/contract";
import type { MenuOption } from "./MenuSelect.js";

// The button editor's workings (brief 5, G2 and G3): a button as it's saved
// (ButtonInput, whole, as the API takes it), made from one as it's read or
// started new; who it tells, with who each reaches now; and the editor's
// choices in words.

// A recipient as it's saved: who it is, without who it reaches now.
export function recipientInput(recipient: ButtonRecipient): RecipientInput {
  switch (recipient.kind) {
    case "PERSON":
      return {
        kind: "PERSON",
        personId: recipient.person.id,
        role: recipient.role,
      };
    case "DEPARTMENT_MANAGERS":
      return {
        kind: "DEPARTMENT_MANAGERS",
        departmentId: recipient.department.id,
        role: recipient.role,
      };
    case "JOB_TITLE":
      return {
        kind: "JOB_TITLE",
        jobTitle: recipient.jobTitle,
        role: recipient.role,
      };
  }
}

// A button as read, as it would be saved unchanged.
export function inputOf(button: Button): ButtonInput {
  return {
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
    directionsImageId: button.directionsImageId,
    fields: button.fields.map((field) => ({
      id: field.id,
      type: field.type,
      title: field.title,
      placeholder: field.placeholder,
      required: field.required,
      ...(field.options === undefined ? {} : { options: field.options }),
      isActive: field.isActive,
    })),
    couriers: button.couriers.map((courier) => ({ ...courier })),
    recipients: button.recipients.map(recipientInput),
  };
}

// Each question's type, as admins know it.
export const FIELD_TYPES: Record<FieldType, string> = {
  FULL_NAME: "Full name",
  COMPANY: "Company",
  EMAIL: "Email",
  PHONE: "Phone",
  PHOTO: "Photo",
  HOST: "Person or department",
  COURIER: "Courier",
  TEXT: "Text",
  YES_NO: "Yes or no",
  CHOICE: "Choice",
  NUMBER: "Number",
  DATE: "Date",
};

// What a new question of each type asks, to be changed as the site likes.
const FIRST_TITLES: Partial<Record<FieldType, string>> = {
  FULL_NAME: "What's your full name?",
  COMPANY: "Which company are you with?",
  EMAIL: "What's your email address?",
  PHONE: "What's your mobile number?",
  PHOTO: "Take your photo",
  HOST: "Who are you here to see?",
  COURIER: "Which courier are you with?",
};

export const newQuestion = (type: FieldType): ButtonFieldInput => ({
  type,
  title: FIRST_TITLES[type] ?? "",
  placeholder: null,
  required: true,
  ...(type === "CHOICE" ? { options: [] } : {}),
  isActive: true,
});

// The questions typed into a box on the kiosk, which can show a hint.
export const TYPED: ReadonlySet<FieldType> = new Set([
  "FULL_NAME",
  "COMPANY",
  "EMAIL",
  "PHONE",
  "TEXT",
  "NUMBER",
]);

// The questions a button of a type can add: none on a sign-out button; the
// person or department on a sign-in or delivery button, a courier on a
// delivery; and each that's asked once, only if it isn't on the button.
export function questionsToAdd(
  type: ButtonType,
  fields: readonly ButtonFieldInput[],
): FieldType[] {
  if (type === "SIGN_OUT") return [];
  const asked = new Set(
    fields.filter((f) => f.isActive).map((field) => field.type),
  );
  return (Object.keys(FIELD_TYPES) as FieldType[]).filter((field) => {
    if (field === "HOST" && type !== "CHECK_IN" && type !== "DELIVERY") {
      return false;
    }
    if (field === "COURIER" && type !== "DELIVERY") return false;
    return REPEATABLE_FIELDS.has(field) || !asked.has(field);
  });
}

// A new button of a type, with the questions its rules need; the words
// are the admin's to write.
export function starter(type: ButtonType): ButtonInput {
  return {
    type,
    internalName: "",
    label: "",
    description: type === "SIGN_OUT" ? null : "",
    iconPreset: type === "SIGN_OUT" ? "SIGN_OUT" : null,
    hostScope: type === "CHECK_IN" ? "PEOPLE" : null,
    defaultVisitMinutes: null,
    thanksHeader: "",
    thanksBody: "",
    returningVisitors: false,
    deliveryDirections: null,
    directionsImageId: null,
    fields:
      type === "CHECK_IN"
        ? [newQuestion("FULL_NAME"), newQuestion("HOST")]
        : type === "NOTIFY"
          ? [newQuestion("FULL_NAME")]
          : type === "DELIVERY"
            ? [newQuestion("COURIER")]
            : [],
    // A delivery button needs a courier: one to name.
    couriers: type === "DELIVERY" ? [newCourier()] : [],
    recipients: [],
  };
}

// The icons, by what they show.
export const ICON_CHOICES: readonly MenuOption<IconPreset | "">[] = [
  { value: "", label: "No icon" },
  { value: "PEOPLE", label: "People" },
  { value: "PERSON", label: "Person" },
  { value: "BRIEFCASE", label: "Briefcase" },
  { value: "TOOLS", label: "Tools" },
  { value: "PACKAGE", label: "Package" },
  { value: "CALENDAR", label: "Calendar" },
  { value: "ID_BADGE", label: "ID badge" },
  { value: "INFO", label: "Information" },
  { value: "QUESTION", label: "Question mark" },
  { value: "SIGN_OUT", label: "Sign out" },
];

export const HOST_SCOPES: readonly MenuOption<HostScope>[] = [
  { value: "PEOPLE", label: "People" },
  { value: "DEPARTMENTS", label: "Departments" },
  { value: "BOTH", label: "People and departments" },
];

// A visit's length, in minutes, or "" for none: the visit then lasts until
// the site's working day ends, or its end-of-day sign-out (D79).
const LENGTHS = [15, 30, 60, 90, 120, 180, 240, 480];

function minutesText(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} minutes`;
  const hours = minutes / 60;
  if (Number.isInteger(hours)) {
    return hours === 1 ? "1 hour" : `${String(hours)} hours`;
  }
  const whole = Math.floor(hours);
  return `${whole === 1 ? "1 hour" : `${String(whole)} hours`} ${String(minutes % 60)} minutes`;
}

export function visitLengths(current: number | null): MenuOption<string>[] {
  const lengths =
    current === null || LENGTHS.includes(current)
      ? LENGTHS
      : [...LENGTHS, current].sort((a, b) => a - b);
  return [
    { value: "", label: "Until the working day ends" },
    ...lengths.map((minutes) => ({
      value: String(minutes),
      label: minutesText(minutes),
    })),
  ];
}

// Which settings the editor shows for a button: who visitors can pick on
// a sign-in button, or on a delivery button that asks who they're here to
// see; the visit length where a visit is made; returning visitors and
// questions on any button but a sign-out one.
export const showsHostScope = (input: ButtonInput) =>
  input.type === "CHECK_IN" ||
  (input.type === "DELIVERY" && input.fields.some((f) => f.type === "HOST"));
export const showsVisitLength = (type: ButtonType) =>
  type === "CHECK_IN" || type === "NOTIFY";
export const showsQuestions = (type: ButtonType) => type !== "SIGN_OUT";
// Who's always told, on a notify-only or delivery button; the fallback
// group on any button but a sign-out one, which tells nobody; couriers and
// directions on a delivery button.
export const showsRecipients = (type: ButtonType) =>
  type === "NOTIFY" || type === "DELIVERY";
export const showsFallback = (type: ButtonType) => type !== "SIGN_OUT";
export const showsCouriers = (type: ButtonType) => type === "DELIVERY";

// The places on the editor a refusal's problems can be shown ({ path } as
// the API writes it, e.g. "fields[2].title"); a problem anywhere else goes
// in the banner.
export function editorPaths(input: ButtonInput): string[] {
  const { type, fields } = input;
  return [
    "label",
    "description",
    "internalName",
    "iconPreset",
    ...(showsHostScope(input) ? ["hostScope"] : []),
    ...(showsVisitLength(type) ? ["defaultVisitMinutes"] : []),
    ...(showsQuestions(type) ? ["returningVisitors", "fields"] : []),
    "thanksHeader",
    "thanksBody",
    ...(showsFallback(type)
      ? [
          "recipients",
          ...input.recipients.flatMap((_, i) =>
            [
              "",
              ".kind",
              ".role",
              ".personId",
              ".departmentId",
              ".jobTitle",
            ].map((part) => `recipients[${String(i)}]${part}`),
          ),
        ]
      : []),
    ...(showsCouriers(type)
      ? [
          "couriers",
          "deliveryDirections",
          "directionsImageId",
          ...input.couriers.flatMap((_, i) =>
            ["", ".id", ".name", ".routing", ".isActive", ".logoImageId"].map(
              (part) => `couriers[${String(i)}]${part}`,
            ),
          ),
        ]
      : []),
    ...fields.flatMap((field, i) =>
      [
        "",
        ".id",
        ".type",
        ".title",
        ".required",
        ".isActive",
        ...(TYPED.has(field.type) ? [".placeholder"] : []),
        ...(field.type === "CHOICE" ? [".options"] : []),
      ].map((part) => `fields[${String(i)}]${part}`),
    ),
  ];
}

// What's left blank that the API needs, in words, found before it's sent:
// the API's own message for a blank names the field as it's sent
// ("fields[3].title"), which isn't written to be shown.
export function blanks(
  input: ButtonInput,
): { path: string; message: string }[] {
  const blank = (text: string | null) => text !== null && text.trim() === "";
  const found: { path: string; message: string }[] = [];
  if (blank(input.label)) {
    found.push({ path: "label", message: "Enter the label on the kiosk." });
  }
  if (input.type !== "SIGN_OUT" && (input.description ?? "").trim() === "") {
    found.push({ path: "description", message: "Enter a description." });
  }
  if (blank(input.internalName)) {
    found.push({
      path: "internalName",
      message: "Enter a name for the visit log.",
    });
  }
  input.fields.forEach((field, i) => {
    if (blank(field.title)) {
      found.push({
        path: `fields[${String(i)}].title`,
        message: "Write the question.",
      });
    }
  });
  input.couriers.forEach((courier, i) => {
    if (blank(courier.name)) {
      found.push({
        path: `couriers[${String(i)}].name`,
        message: "Enter the courier's name.",
      });
    }
  });
  if (blank(input.thanksHeader)) {
    found.push({ path: "thanksHeader", message: "Enter a heading." });
  }
  if (blank(input.thanksBody)) {
    found.push({ path: "thanksBody", message: "Enter a message." });
  }
  return found;
}

// A new courier, to name, going to the people told.
export const newCourier = (): CourierInput => ({
  name: "",
  routing: "DISPATCH",
  isActive: true,
  logoImageId: null,
});

// Where a courier's deliveries go (D66).
export const COURIER_ROUTES: readonly MenuOption<CourierRouting>[] = [
  { value: "DISPATCH", label: "The people told" },
  { value: "RECIPIENT", label: "The person the driver picks" },
];

// One of the people a button tells, as the editor shows it: who it is, and
// who it reaches now, by name (D85, D86).
export interface Told {
  input: RecipientInput;
  name: string;
  // Active people only; empty when it reaches nobody now.
  reaches: string[];
}

// A job title as HRT's people have it, case and spaces aside (the API's
// own match).
export const jobTitleKey = (title: string) =>
  title.trim().toLocaleLowerCase("en-AU");

// A recipient as read, with who the API says it reaches now.
export function toldOf(recipient: ButtonRecipient): Told {
  const input = recipientInput(recipient);
  switch (recipient.kind) {
    case "PERSON":
      return {
        input,
        name: recipient.person.name,
        reaches: recipient.person.isActive ? [recipient.person.name] : [],
      };
    case "DEPARTMENT_MANAGERS":
      return {
        input,
        name: recipient.department.name,
        reaches: recipient.managers
          .filter((manager) => manager.isActive)
          .map((manager) => manager.name),
      };
    case "JOB_TITLE":
      return {
        input,
        name: recipient.jobTitle,
        reaches: recipient.people
          .filter((person) => person.isActive)
          .map((person) => person.name),
      };
  }
}

// A person picked.
export const toldPerson = (
  person: PersonSummary,
  role: RecipientRole,
): Told => ({
  input: { kind: "PERSON", personId: person.id, role },
  name: person.name,
  reaches: person.isActive ? [person.name] : [],
});

// A department's managers picked: those active and based at the site,
// whose people are `here` (D86).
export const toldDepartment = (
  department: SiteDepartment,
  here: readonly SitePerson[],
  role: RecipientRole,
): Told => ({
  input: { kind: "DEPARTMENT_MANAGERS", departmentId: department.id, role },
  name: department.name,
  reaches: managersHere(department, here),
});

export function managersHere(
  department: SiteDepartment,
  here: readonly SitePerson[],
): string[] {
  const ids = new Set(here.map((person) => person.id));
  return department.managers
    .filter((manager) => manager.isActive && ids.has(manager.id))
    .map((manager) => manager.name);
}

// The job titles held by the site's active people, each once, by name,
// with who holds it.
export function jobTitles(
  here: readonly SitePerson[],
): { title: string; holders: string[] }[] {
  const byKey = new Map<string, { title: string; holders: string[] }>();
  for (const person of here) {
    if (!person.isActive || person.jobTitle.trim() === "") continue;
    const key = jobTitleKey(person.jobTitle);
    const held = byKey.get(key) ?? {
      title: person.jobTitle.trim(),
      holders: [],
    };
    held.holders.push(person.name);
    byKey.set(key, held);
  }
  return [...byKey.values()].sort((a, b) =>
    a.title.localeCompare(b.title, "en-AU"),
  );
}

export const toldJobTitle = (
  title: string,
  holders: string[],
  role: RecipientRole,
): Told => ({
  input: { kind: "JOB_TITLE", jobTitle: title, role },
  name: title,
  reaches: holders,
});

// Who it reaches, in words: everyone when they're few, else a count.
export function reachText(told: Told): string {
  const { reaches } = told;
  if (told.input.kind === "PERSON") {
    return reaches.length === 0 ? "No longer active in HRT, so not told" : "";
  }
  if (reaches.length === 0) return "Reaches nobody here now";
  if (reaches.length <= 3) return `Reaches ${listText(reaches)}`;
  return `Reaches ${String(reaches.length)} people: ${reaches.slice(0, 2).join(", ")} and ${String(reaches.length - 2)} more`;
}

const listText = (names: readonly string[]) =>
  names.length === 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

// What kind of recipient it is, in words.
export const RECIPIENT_KINDS: Record<RecipientInput["kind"], string> = {
  PERSON: "Person",
  DEPARTMENT_MANAGERS: "Department's managers",
  JOB_TITLE: "Job title",
};
