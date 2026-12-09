import { z } from "zod";
import { ANSWER_TEXT_LIMITS } from "./sign-in.js";

// Returning visitors at the kiosk (brief 3, E4; D64, D65). A button that
// remembers visitors asks for email first; the kiosk then looks it up. On
// a shared kiosk, typing an email mustn't reveal someone else's details, so
// it's two steps: the lookup gives only enough to ask "Is this you, Sam
// P.?", and "Yes, that's me" asks for the rest, with the last photo while
// it's kept. The email goes in the body, never in the URL.

// POST /api/kiosk/visitors/lookup and /api/kiosk/visitors/confirm.
export const KioskVisitorRequest = z
  .strictObject({
    buttonId: z
      .number()
      .int()
      .positive()
      .describe(
        "The button the visitor chose, from the configuration: one with returningVisitors on",
      ),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(ANSWER_TEXT_LIMITS.EMAIL)
      .pipe(z.email({ error: "This isn't an email address." }))
      .describe("As the visitor typed it; case is ignored"),
  })
  .meta({ id: "KioskVisitorRequest" });
export type KioskVisitorRequest = z.infer<typeof KioskVisitorRequest>;

// What the "Is this you?" screen shows, and nothing more (D65).
export const KioskVisitorLookup = z
  .object({
    visitor: z
      .object({
        shortName: z
          .string()
          .describe(
            'First name and last initial, as "Sam P.", from the name they gave last time',
          ),
        phoneEnding: z
          .string()
          .nullable()
          .describe(
            "The last three digits of the phone number they gave last time, or null if they gave none",
          ),
        lastVisitAt: z.iso
          .datetime()
          .describe("When they last signed in here, in UTC"),
        lastHostName: z
          .string()
          .nullable()
          .describe(
            "Who they came to see last time: a person as first name and last initial, or a department by name; null when the button told its own people",
          ),
      })
      .nullable()
      .describe(
        "Null when this site doesn't know the email, or has stopped remembering it",
      ),
  })
  .meta({ id: "KioskVisitorLookup" });
export type KioskVisitorLookup = z.infer<typeof KioskVisitorLookup>;

// Once the visitor confirms: what fills in the button's questions, and
// their last photo while it's kept (D64). Not the email: the kiosk has it,
// and its responses carry none (brief 3, section 4).
export const KioskReturningVisitor = z
  .object({
    visitor: z
      .object({
        fullName: z.string(),
        company: z.string().nullable(),
        phone: z.string().nullable(),
        photo: z.string().nullable().meta({
          contentEncoding: "base64",
          contentMediaType: "image/jpeg",
          description:
            'Their last photo, a JPEG in base64, to offer back with "Use this photo"; null unless photoStatus is KEPT',
        }),
        photoStatus: z
          .enum(["KEPT", "EXPIRED", "NEVER_TAKEN"])
          .describe(
            'Their photo here (D83). KEPT: offer it back. EXPIRED: "we have your details from your last visit, but your photo has expired: please take another" (D64). NEVER_TAKEN: they signed in before a photo was asked for; a button that asks for one says something like "There\'s a new requirement for signing in: please take a photo"',
          ),
      })
      .nullable()
      .describe(
        "Null when this site doesn't know the email, or has stopped remembering it since the lookup",
      ),
  })
  .meta({ id: "KioskReturningVisitor" });
export type KioskReturningVisitor = z.infer<typeof KioskReturningVisitor>;
