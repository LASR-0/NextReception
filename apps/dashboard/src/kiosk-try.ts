import {
  HOST_SEARCH,
  type HostScope,
  KioskAnswer,
  type KioskButton,
  type KioskCourier,
  type KioskDepartment,
  type KioskField,
  type SitePerson,
} from "@nextreception/contract";

// Trying the kiosk in the dashboard (Luke, 15 Dec): a visitor's way through
// a site's setup as it is now, from the home screen to Thanks and back,
// all in the browser. Nothing is sent: no one is signed in, told or
// recognised. These are the rules the kiosk follows, so the try matches it.

// A button that asks questions: any but sign-out.
export type AskingButton = Exclude<KioskButton, { type: "SIGN_OUT" }>;

// Who a visitor picked in "Who are you here to see?".
export type HostPick =
  | { kind: "PERSON"; id: number; name: string; detail: string }
  | { kind: "DEPARTMENT"; id: number; name: string };

// An answer, by its question's kind.
export type TryAnswer =
  | { kind: "typed"; value: string }
  | { kind: "yesNo"; value: boolean }
  | { kind: "choice"; value: string }
  | { kind: "host"; pick: HostPick }
  | { kind: "courier"; courier: KioskCourier }
  | { kind: "photo" };

export type TryAnswers = Readonly<Record<number, TryAnswer>>;

// The questions a visitor is asked, in order. A delivery asks who it's
// for only once the courier picked goes to the person picked (D66).
export function askedFields(
  button: AskingButton,
  answers: TryAnswers,
): KioskField[] {
  if (button.type !== "DELIVERY") return button.fields;
  const toPerson = button.fields.some((field) => {
    const answer = answers[field.id];
    return (
      field.type === "COURIER" &&
      answer?.kind === "courier" &&
      answer.courier.routing === "RECIPIENT"
    );
  });
  return button.fields.filter((field) => field.type !== "HOST" || toPerson);
}

// The questions answered by typing.
export const TYPED_FIELDS: ReadonlySet<KioskField["type"]> = new Set([
  "FULL_NAME",
  "COMPANY",
  "EMAIL",
  "PHONE",
  "TEXT",
  "NUMBER",
]);

// A typed answer as the API would take it: what's kept, or why it's
// refused, by the same rules (the contract's answer schemas). Empty is
// no answer.
export function checkTyped(
  field: KioskField,
  text: string,
): { value: string | null } | { problem: string } {
  const trimmed = text.trim();
  if (trimmed === "") {
    return field.required
      ? { problem: "This one needs an answer." }
      : { value: null };
  }
  const value = field.type === "NUMBER" ? Number(trimmed) : trimmed;
  if (field.type === "NUMBER" && !Number.isFinite(value)) {
    return { problem: "This needs a number." };
  }
  const parsed = KioskAnswer.safeParse({
    type: field.type,
    fieldId: field.id,
    value,
  });
  if (parsed.success) return { value: trimmed };
  return {
    problem: parsed.error.issues[0]?.message ?? "This answer can't be used.",
  };
}

// Text as the search compares it: without case or accents.
const folded = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-AU");

// "Who are you here to see?": the site's active people whose name holds
// every word typed, then the departments the visitor can pick, as many as
// the kiosk shows. The kiosk's own search also finds people based at
// other sites; this finds the site's own.
export function searchHosts(
  query: string,
  scope: HostScope | undefined,
  people: readonly SitePerson[],
  departments: readonly KioskDepartment[],
): HostPick[] | null {
  if (query.trim().length < HOST_SEARCH.queryMin) return null;
  const words = folded(query).split(/\s+/).filter(Boolean);
  const matches = (name: string) => {
    const name_ = folded(name);
    return words.every((word) => name_.includes(word));
  };
  const found: HostPick[] = [];
  if (scope !== "DEPARTMENTS") {
    for (const person of people) {
      if (person.isActive && matches(person.name)) {
        found.push({
          kind: "PERSON",
          id: person.id,
          name: person.name,
          detail:
            person.jobTitle === ""
              ? person.departmentName
              : `${person.jobTitle} · ${person.departmentName}`,
        });
      }
    }
  }
  if (scope !== "PEOPLE") {
    for (const department of departments) {
      if (matches(department.name)) {
        found.push({
          kind: "DEPARTMENT",
          id: department.id,
          name: department.name,
        });
      }
    }
  }
  return found.slice(0, HOST_SEARCH.results);
}

// First name and last initial, as the kiosk shows people: "Sam P.".
export function shortName(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (first === undefined) return "Visitor";
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return last === undefined ? first : `${first} ${last.charAt(0)}.`;
}

// Initials for a row's badge: "SP".
export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toLocaleUpperCase("en-AU"))
    .join("");
}

// What the Thanks screen and the sign-out list say about a visit: the
// visitor's name from their name question, and who they came to see (the
// pick, else the button's own people, by its label).
export function visitOf(
  button: AskingButton,
  answers: TryAnswers,
): { shortName: string; hostName: string | null } {
  let name: string | null = null;
  let host: string | null = null;
  for (const field of button.fields) {
    const answer = answers[field.id];
    if (field.type === "FULL_NAME" && answer?.kind === "typed") {
      name = answer.value;
    }
    if (answer?.kind === "host") host = answer.pick.name;
  }
  return {
    shortName: name === null ? "Visitor" : shortName(name),
    hostName: host ?? (button.type === "CHECK_IN" ? null : button.label),
  };
}

// The courier a delivery's driver picked, when it goes to dispatch: the
// button's directions show before Thanks.
export function dispatchCourier(
  button: AskingButton,
  answers: TryAnswers,
): KioskCourier | null {
  if (button.type !== "DELIVERY") return null;
  for (const field of button.fields) {
    const answer = answers[field.id];
    if (answer?.kind === "courier" && answer.courier.routing === "DISPATCH") {
      return answer.courier;
    }
  }
  return null;
}
