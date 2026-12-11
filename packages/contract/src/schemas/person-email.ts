import { z } from "zod";

// A person's email address (brief 4, G3), for admins: HRT's rule makes one
// for everyone (first.last@EMAIL_DOMAIN), and an override replaces it where
// that's wrong (a longer surname, a contractor's address). Emails go to
// the override when there is one.

export const PersonEmail = z
  .object({
    personId: z.number().int(),
    derivedEmail: z.string().describe("The address HRT's rule makes"),
    emailOverride: z
      .string()
      .nullable()
      .describe("The address set in its place; null for none"),
    email: z.string().describe("The address emails go to"),
  })
  .meta({ id: "PersonEmail" });
export type PersonEmail = z.infer<typeof PersonEmail>;

export const SetEmailOverrideRequest = z
  .strictObject({
    emailOverride: z
      .email({ error: "That isn't an email address." })
      .max(254)
      .describe(
        "The address to use instead; one another active person already has is refused",
      ),
  })
  .meta({ id: "SetEmailOverrideRequest" });
export type SetEmailOverrideRequest = z.infer<typeof SetEmailOverrideRequest>;
