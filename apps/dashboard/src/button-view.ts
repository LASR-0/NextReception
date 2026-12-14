import type { ButtonType } from "@nextreception/contract";

// What Kiosk setup says about a site's buttons (brief 5, G).

// Each type of button, as admins know it.
export const BUTTON_TYPES: Record<ButtonType, string> = {
  CHECK_IN: "Sign in",
  NOTIFY: "Notify only",
  DELIVERY: "Delivery",
  SIGN_OUT: "Sign out",
};

// The types Add button offers. Notify only and Delivery need people to tell
// and couriers, which the editor gains in G3.
export const ADDABLE: readonly ButtonType[] = ["CHECK_IN", "SIGN_OUT"];

// The ids in their order with the one at `index` moved one place up (-1)
// or down (+1); the same order if it can't go further.
export function moved(
  ids: readonly number[],
  index: number,
  by: -1 | 1,
): number[] {
  const to = index + by;
  if (to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  const [id] = next.splice(index, 1);
  if (id !== undefined) next.splice(to, 0, id);
  return next;
}
