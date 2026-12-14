import type { Refusal } from "./api.js";

// Where a refusal's problems go on a form (brief 5, A5). The API names
// each problem's place in the body it was sent ({ path, rule }, e.g.
// "fields[2].options") and writes a message for the first. So the field
// at the first problem's path gets that message, any other field with a
// problem is marked too, and what no field on the form shows (the whole
// body, or a field the form doesn't have) goes in a banner above it.

export const ALSO_WRONG = "This needs changing too.";
// When a problem is somewhere the form doesn't show, which it can't fix.
export const SOMETHING_ELSE =
  "Something this form doesn't show needs changing too. If it keeps happening, tell an admin.";

// The message to show against the field at `path`, or null when it's fine.
export function problemAt(
  refusal: Refusal | null,
  path: string,
): string | null {
  if (refusal === null) return null;
  const [first, ...rest] = refusal.details;
  if (first?.path === path) return refusal.message;
  return rest.some((detail) => detail.path === path) ? ALSO_WRONG : null;
}

// The message for the banner above the form, given the paths of the fields
// it shows; null when every problem is against a field. A refusal of the
// whole request (forbidden, not found, a conflict) has no details, so its
// message goes here.
export function problemAbove(
  refusal: Refusal | null,
  shownPaths: readonly string[],
): string | null {
  if (refusal === null) return null;
  const [first, ...rest] = refusal.details;
  if (first === undefined || !shownPaths.includes(first.path)) {
    return refusal.message;
  }
  return rest.some((detail) => !shownPaths.includes(detail.path))
    ? SOMETHING_ELSE
    : null;
}
