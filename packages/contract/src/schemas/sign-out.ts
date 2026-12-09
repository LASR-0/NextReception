import { z } from "zod";

// The kiosk's sign-out screen (brief 3, E5): who is signed in at the
// device's site, as the screen shows them, and signing one out. People
// appear as first name and last initial (brief 3, section 4); the kiosk
// searches the list itself.

export const KioskSignedInVisitor = z
  .object({
    visitId: z.number().int(),
    shortName: z.string().describe('First name and last initial, as "Sam P."'),
    hostName: z
      .string()
      .nullable()
      .describe(
        "Who they're here to see: a person as first name and last initial, or a department by name; null when the button told its own people",
      ),
    buttonLabel: z
      .string()
      .describe("The label of the button they signed in with, as it was"),
    signedInAt: z.iso.datetime().describe("In UTC"),
  })
  .meta({ id: "KioskSignedInVisitor" });

// GET /api/kiosk/signed-in.
export const KioskSignedInList = z
  .object({
    visitors: z
      .array(KioskSignedInVisitor)
      .describe("Everyone signed in at this site, earliest first"),
  })
  .meta({ id: "KioskSignedInList" });
export type KioskSignedInList = z.infer<typeof KioskSignedInList>;

// POST /api/kiosk/sign-out.
export const KioskSignOutRequest = z
  .strictObject({
    visitId: z
      .number()
      .int()
      .positive()
      .describe("A visit from the signed-in list"),
  })
  .meta({ id: "KioskSignOutRequest" });
export type KioskSignOutRequest = z.infer<typeof KioskSignOutRequest>;

export const KioskSignOut = z
  .object({
    shortName: z
      .string()
      .describe('First name and last initial, as "Sam P.", to say goodbye'),
    alreadySignedOut: z
      .boolean()
      .describe(
        "True when the visit was already signed out, by someone else or an earlier tap: nothing changed",
      ),
  })
  .meta({ id: "KioskSignOut" });
export type KioskSignOut = z.infer<typeof KioskSignOut>;
