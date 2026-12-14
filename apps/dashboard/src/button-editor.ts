import {
  type Button,
  type ButtonFieldInput,
  type ButtonInput,
  type ButtonRecipient,
  type ButtonType,
  type FieldType,
  type HostScope,
  type IconPreset,
  type RecipientInput,
  REPEATABLE_FIELDS,
} from "@nextreception/contract";
import type { MenuOption } from "./MenuSelect.js";

// The button editor's workings (brief 5, G2): a button as it's saved
// (ButtonInput, whole, as the API takes it), made from one as it's read or
// started new; and the editor's choices in words.

// A recipient as it's saved: who it is, without who it reaches now.
function recipientInput(recipient: ButtonRecipient): RecipientInput {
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
    fields:
      type === "CHECK_IN"
        ? [newQuestion("FULL_NAME"), newQuestion("HOST")]
        : type === "NOTIFY"
          ? [newQuestion("FULL_NAME")]
          : [],
    couriers: [],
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
  if (blank(input.thanksHeader)) {
    found.push({ path: "thanksHeader", message: "Enter a heading." });
  }
  if (blank(input.thanksBody)) {
    found.push({ path: "thanksBody", message: "Enter a message." });
  }
  return found;
}
