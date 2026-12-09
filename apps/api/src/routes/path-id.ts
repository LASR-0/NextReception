import type { Request } from "express";
import { HttpError } from "../errors.js";

// The largest id the database holds (Prisma's Int is 32-bit).
const MAX_ID = 2_147_483_647;

// The id in a route's path (`:id`, or the parameter named), a positive
// whole number the database could hold. Anything else is a 404, like an id
// nothing has, with `missing` as the message.
export function pathId(req: Request, missing: string, name = "id"): number {
  const id = req.params[name];
  const number =
    typeof id === "string" && /^[1-9]\d*$/.test(id) ? Number(id) : 0;
  if (number < 1 || number > MAX_ID) throw new HttpError("not_found", missing);
  return number;
}

export const NO_SITE = "There's no site with that id.";
export const NO_BUTTON = "There's no button with that id.";
export const NO_DEPARTMENT = "There's no active department with that id.";
export const NO_DEVICE = "There's no device with that id.";
export const NO_VISIT = "There's no visit with that id.";
// Couriers don't sign in (D82), so neither sign-out applies to a delivery.
export const DELIVERY_NOT_SIGNED_IN =
  "Deliveries aren't signed in, so there's nothing to sign out.";
