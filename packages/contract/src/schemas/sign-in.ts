import { z } from "zod";
import { BUTTON_TEXT_LIMITS } from "./button.js";
import { FieldType } from "./kiosk-enums.js";
import { plainText } from "./shared.js";

// Signing in at the kiosk (brief 3, E2): the button the visitor chose and
// their answers to its questions. The API checks every answer against the
// site's published setup (D59), so these schemas check only each answer's
// own shape. Answers are joined by their question's `type`, as the
// configuration's questions are (D56), so the Swift client gets an enum with
// a case for each type.
//
// Everything a visitor types is plain text (D62's rules), trimmed, with a
// limit per type. A question left unanswered is left out: an answer is
// never empty.

// The longest answer of each kind a visitor types, in characters, after
// trimming. A choice is one of its question's options, so as long as those.
export const ANSWER_TEXT_LIMITS = {
  FULL_NAME: 100,
  COMPANY: 100,
  EMAIL: 254,
  PHONE: 30,
  TEXT: 500,
  CHOICE: BUTTON_TEXT_LIMITS.option,
} as const;

// The largest number a NUMBER question takes, either side of zero.
export const ANSWER_NUMBER_MAX = 999_999_999;

const fieldId = z
  .number()
  .int()
  .positive()
  .describe("The question's id, from the configuration");

const answerText = (max: number) => plainText({ max }).min(1);

// The visitor's name or company.
export const KioskNameAnswer = z
  .strictObject({
    type: FieldType.extract(["FULL_NAME", "COMPANY"]),
    fieldId,
    value: answerText(ANSWER_TEXT_LIMITS.FULL_NAME),
  })
  .meta({ id: "KioskNameAnswer" });

// An answer in the visitor's own words, on one line.
export const KioskTextAnswer = z
  .strictObject({
    type: z.literal("TEXT"),
    fieldId,
    value: answerText(ANSWER_TEXT_LIMITS.TEXT),
  })
  .meta({ id: "KioskTextAnswer" });

export const KioskEmailAnswer = z
  .strictObject({
    type: z.literal("EMAIL"),
    fieldId,
    value: z
      .string()
      .trim()
      .toLowerCase()
      .max(ANSWER_TEXT_LIMITS.EMAIL)
      .pipe(z.email({ error: "This isn't an email address." }))
      .describe("Kept lowercased"),
  })
  .meta({ id: "KioskEmailAnswer" });

// Digits, spaces, brackets and dashes, with a leading + for an
// international number: what people write a phone number with.
const PHONE = /^\+?[\d ()-]+$/;

export const KioskPhoneAnswer = z
  .strictObject({
    type: z.literal("PHONE"),
    fieldId,
    value: answerText(ANSWER_TEXT_LIMITS.PHONE)
      .refine(
        (value) => {
          const digits = value.replace(/\D/g, "").length;
          return PHONE.test(value) && digits >= 6 && digits <= 15;
        },
        {
          error:
            "A phone number is 6 to 15 digits, with spaces, brackets, dashes or a leading + if you like.",
          params: { rule: "phone_number" },
        },
      )
      .meta({ pattern: PHONE.source }),
  })
  .meta({ id: "KioskPhoneAnswer" });

export const KioskYesNoAnswer = z
  .strictObject({
    type: z.literal("YES_NO"),
    fieldId,
    value: z.boolean(),
  })
  .meta({ id: "KioskYesNoAnswer" });

export const KioskChoiceAnswer = z
  .strictObject({
    type: z.literal("CHOICE"),
    fieldId,
    value: answerText(ANSWER_TEXT_LIMITS.CHOICE).describe(
      "One of the question's options, as the configuration gives it",
    ),
  })
  .meta({ id: "KioskChoiceAnswer" });

export const KioskNumberAnswer = z
  .strictObject({
    type: z.literal("NUMBER"),
    fieldId,
    value: z.number().min(-ANSWER_NUMBER_MAX).max(ANSWER_NUMBER_MAX),
  })
  .meta({ id: "KioskNumberAnswer" });

// A calendar date, as YYYY-MM-DD: a day, with no time or zone. Checked by
// hand rather than with Temporal, which browsers don't all have yet, as the
// dashboard uses this package too.
export const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isCalendarDate = (value: string): boolean => {
  const match = DATE.exec(value);
  if (match === null) return false;
  const [year, month, day] = match.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    year >= 1900 &&
    year <= 2100 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

export const KioskDateAnswer = z
  .strictObject({
    type: z.literal("DATE"),
    fieldId,
    value: z
      .string()
      .refine(isCalendarDate, {
        error: "A date is YYYY-MM-DD, like 2026-12-08.",
        params: { rule: "calendar_date" },
      })
      .meta({
        description: "A calendar day, YYYY-MM-DD, from 1900 to 2100",
        pattern: DATE.source,
        example: "2026-12-08",
      }),
  })
  .meta({ id: "KioskDateAnswer" });

// Who the visitor picked: a person, or a department, as the question's
// scope allows.
export const KioskHostPerson = z
  .strictObject({
    kind: z.literal("PERSON"),
    personId: z.number().int().positive(),
  })
  .meta({ id: "KioskHostPerson" });

export const KioskHostDepartment = z
  .strictObject({
    kind: z.literal("DEPARTMENT"),
    departmentId: z
      .number()
      .int()
      .positive()
      .describe("One of the configuration's departments"),
  })
  .meta({ id: "KioskHostDepartment" });

export const KioskHostPick = z
  .discriminatedUnion("kind", [KioskHostPerson, KioskHostDepartment])
  .meta({ id: "KioskHostPick" });
export type KioskHostPick = z.infer<typeof KioskHostPick>;

export const KioskHostAnswer = z
  .strictObject({
    type: z.literal("HOST"),
    fieldId,
    host: KioskHostPick,
  })
  .meta({ id: "KioskHostAnswer" });

export const KioskCourierAnswer = z
  .strictObject({
    type: z.literal("COURIER"),
    fieldId,
    courierId: z
      .number()
      .int()
      .positive()
      .describe("One of the button's couriers, from the configuration"),
  })
  .meta({ id: "KioskCourierAnswer" });

// The visitor's photo (D63, D64): one just taken at the kiosk, or a
// returning visitor's photo from last time, as "Use this photo" chose it.
export const KioskPhotoTaken = z
  .strictObject({
    kind: z.literal("TAKEN"),
    // A JPEG, at most 4 MB, base64 with padding. The API checks it, then
    // keeps only its own re-encoding, with no metadata, at most 800 px on
    // the longer side.
    jpeg: z.string().meta({
      contentEncoding: "base64",
      contentMediaType: "image/jpeg",
      description:
        "The JPEG, base64 with padding: send one at most 1600 px on its longer side",
    }),
  })
  .meta({ id: "KioskPhotoTaken" });

export const KioskPhotoKept = z
  .strictObject({
    kind: z.literal("KEPT"),
  })
  .meta({
    id: "KioskPhotoKept",
    description:
      "The returning visitor's photo from last time, as the confirmation gave it, found by the sign-in's email answer. Refused as photo_expired once it's no longer kept: the kiosk then asks for a new one",
  });

export const KioskPhotoPick = z
  .discriminatedUnion("kind", [KioskPhotoTaken, KioskPhotoKept])
  .meta({ id: "KioskPhotoPick" });

export const KioskPhotoAnswer = z
  .strictObject({
    type: z.literal("PHOTO"),
    fieldId,
    photo: KioskPhotoPick,
  })
  .meta({ id: "KioskPhotoAnswer" });

// One answered question.
export const KioskAnswer = z
  .discriminatedUnion("type", [
    KioskNameAnswer,
    KioskTextAnswer,
    KioskEmailAnswer,
    KioskPhoneAnswer,
    KioskYesNoAnswer,
    KioskChoiceAnswer,
    KioskNumberAnswer,
    KioskDateAnswer,
    KioskHostAnswer,
    KioskCourierAnswer,
    KioskPhotoAnswer,
  ])
  .meta({ id: "KioskAnswer" });
export type KioskAnswer = z.infer<typeof KioskAnswer>;

// The largest sign-in request the API reads, in bytes: a 4 MB photo in
// base64 (a third larger) and every other answer, with room to spare. Other
// requests have the API's own, smaller limit (BODY_LIMIT_BYTES).
export const SIGN_IN_BODY_LIMIT_BYTES = 6 * 1024 * 1024;

// The most answers a sign-in can have: one per question a button can ask.
export const SIGN_IN_ANSWERS_MAX = 20;

// POST /api/kiosk/sign-in.
export const KioskSignInRequest = z
  .strictObject({
    signInKey: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,64}$/)
      .describe(
        "A new random key for each sign-in, such as a UUID; a sign-in sent again with the same key gives the first one's answer and makes no second visit (D76)",
      ),
    buttonId: z
      .number()
      .int()
      .positive()
      .describe("The button the visitor chose, from the configuration"),
    answers: z
      .array(KioskAnswer)
      .max(SIGN_IN_ANSWERS_MAX)
      .describe(
        "The questions answered, each once, in any order; one not answered is left out",
      ),
  })
  .meta({ id: "KioskSignInRequest" });
export type KioskSignInRequest = z.infer<typeof KioskSignInRequest>;

// What the Thanks screen needs (brief 3, E2; brief 4, D94).
export const KioskSignIn = z
  .object({
    visitId: z.number().int(),
    hostName: z
      .string()
      .describe(
        "The person or department picked, or the button's label when its own people are told",
      ),
    toldCount: z
      .number()
      .int()
      .min(0)
      .describe(
        "How many people were emailed. 0: nobody could be told, so the Thanks screen says nobody has been",
      ),
    toldFirstName: z
      .string()
      .nullable()
      .describe(
        'The first name of the one person told, for "Sam has been told you\'re here"; null when several were ("Someone has been told you\'re here") or nobody',
      ),
  })
  .meta({ id: "KioskSignIn" });
export type KioskSignIn = z.infer<typeof KioskSignIn>;
