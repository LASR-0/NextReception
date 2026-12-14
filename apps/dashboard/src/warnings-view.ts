import type { RoutingWarnings, WarnedPerson } from "@nextreception/contract";

type ButtonRoutingWarning = RoutingWarnings["buttons"][number];

// The routing warnings' words and addresses (brief 5, I1): where an email
// would reach nobody now, as published (brief 4, C3). The banner shows for
// a button or a department that could reach nobody, or a backup chain
// that loops (Luke, 15 Dec); people away with nobody to pass to are
// listed with them, but don't raise it alone, as their visitors still go
// to the button's fallback group.

export const raisesBanner = (warnings: RoutingWarnings): boolean =>
  warnings.buttons.length > 0 ||
  warnings.departments.length > 0 ||
  warnings.loops.length > 0;

const count = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

// "a", "a and b", "a, b and c".
export function listed(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
}

// The banner's words: what reaches nobody, and the loops.
export function bannerText(warnings: RoutingWarnings): string {
  const { buttons, departments, loops } = warnings;
  const sentences: string[] = [];
  const reaching = [
    ...(buttons.length > 0 ? [count(buttons.length, "button", "buttons")] : []),
    ...(departments.length > 0
      ? [count(departments.length, "department", "departments")]
      : []),
  ];
  if (reaching.length > 0) {
    const one = buttons.length + departments.length === 1;
    sentences.push(
      `${listed(reaching)} on the iPads ${one ? "reaches" : "reach"} nobody now.`,
    );
  }
  if (loops.length > 0) {
    sentences.push(
      `${count(loops.length, "backup chain goes", "backup chains go")} round in a loop.`,
    );
  }
  return sentences.join(" ");
}

// What's wrong with a button, in words.
export function buttonProblem(
  problem: ButtonRoutingWarning["problem"],
): string {
  return problem === "REACHES_NOBODY"
    ? "Nobody it tells can be told now, and nobody in its fallback group either."
    : "Nobody in its fallback group can be told now, so a visitor whose host can't be told reaches nobody.";
}

// On the Departments tab, under its managers.
export const DEPARTMENT_UNREACHABLE =
  "On the iPads now, none of them can be told, even through their backups. Visitors who pick it go to the button's fallback group.";

export const DEPARTMENT_PROBLEM =
  "None of its managers here can be told now, even through their backups, so visitors who pick it go to the button's fallback group.";

// Where each warning is fixed.
export const buttonAddress = (warning: ButtonRoutingWarning) =>
  `/kiosk/buttons/${String(warning.buttonId)}?site=${String(warning.siteId)}`;

export const departmentsAddress = (siteId: number) =>
  `/kiosk/departments?site=${String(siteId)}`;

// A person's panel on their site's People page; null when their HRT
// location has no site.
export const personAddress = (person: WarnedPerson): string | null =>
  person.siteId === null
    ? null
    : `/people/${String(person.id)}?site=${String(person.siteId)}`;
