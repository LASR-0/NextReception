import { z } from "zod";
import { ButtonType, FieldType } from "./kiosk-enums.js";
import { TimeOfDay } from "./shared.js";
import { DATE, isCalendarDate } from "./sign-in.js";

// Visits (brief 3), matching the database's enums (apps/api's
// schema.prisma; a test there keeps the two the same).

// Whether a visitor is still on site. The evacuation list is every visit at
// a site that is SIGNED_IN. A courier's delivery is DELIVERED from the
// start: couriers don't sign in, so it's never signed in or out (D82).
export const VisitStatus = z
  .enum(["SIGNED_IN", "SIGNED_OUT", "DELIVERED"])
  .meta({ id: "VisitStatus" });
export type VisitStatus = z.infer<typeof VisitStatus>;

// How a visit ended: KIOSK, by the visitor; HOST_LINK, by a host from an
// email; DASHBOARD, by staff in the dashboard; VISIT_WINDOW, at the end of
// the window the host set; END_OF_DAY, by the site's end-of-day sign-out.
export const SignOutMethod = z
  .enum(["KIOSK", "HOST_LINK", "DASHBOARD", "VISIT_WINDOW", "END_OF_DAY"])
  .meta({ id: "SignOutMethod" });
export type SignOutMethod = z.infer<typeof SignOutMethod>;

// Visits in the dashboard (brief 3, F3): a site's visits for a day, a
// visit's detail, and its photo, each limited to what the caller may see
// (D69). Times are UTC; the list gives the site's time zone to show them in.

// GET /api/visits.
export const VisitsQuery = z.strictObject({
  siteId: z.coerce.number().int().positive().describe("The site"),
  date: z
    .string()
    .refine(isCalendarDate, {
      error: "A date is YYYY-MM-DD, like 2026-12-08.",
      params: { rule: "calendar_date" },
    })
    .optional()
    .meta({
      description:
        "The day, in the site's time zone, YYYY-MM-DD; today there if left out",
      pattern: DATE.source,
      example: "2026-12-08",
    }),
  status: VisitStatus.optional().describe("Only visits with this status"),
});
export type VisitsQuery = z.infer<typeof VisitsQuery>;

const visitFields = {
  id: z.number().int(),
  siteId: z.number().int(),
  visitorName: z
    .string()
    .describe("Empty for a delivery whose button doesn't ask a name (D87)"),
  visitorCompany: z.string().nullable(),
  buttonName: z
    .string()
    .describe("The button's internal name, as it was when they signed in"),
  buttonLabel: z.string().describe("The button's label, as it was"),
  buttonType: ButtonType,
  hostName: z
    .string()
    .nullable()
    .describe(
      "The person or department picked, as named then; null when the button told its own people",
    ),
  courierName: z.string().nullable().describe("A delivery's courier"),
  status: VisitStatus,
  signedInAt: z.iso.datetime(),
  expectedOutAt: z.iso
    .datetime()
    .nullable()
    .describe("When the visit window ends (D79); null for a delivery"),
  signedOutAt: z.iso.datetime().nullable(),
  signOutMethod: z.enum(SignOutMethod.options).nullable(),
  signedOutBy: z
    .string()
    .nullable()
    .describe("A staff member's email, or the kiosk iPad's name"),
  claimedByName: z
    .string()
    .nullable()
    .describe(
      "Who claimed the visit, as HRT names them; null until someone does (brief 4, D96)",
    ),
  claimedAt: z.iso.datetime().nullable(),
  anyoneTold: z
    .boolean()
    .describe(
      "Whether anyone was emailed of the arrival: a signed-in visit someone was told of and nobody has claimed is waiting for a host",
    ),
  hasPhoto: z
    .boolean()
    .describe("Whether GET /api/visits/{id}/photo has a photo to give"),
  canAct: z
    .boolean()
    .describe(
      "Whether the caller may act on this visit (sign it out now; claim it from brief 4), not only see it (D69)",
    ),
};

export const VisitSummary = z.object(visitFields).meta({ id: "VisitSummary" });
export type VisitSummary = z.infer<typeof VisitSummary>;

export const VisitList = z
  .object({
    site: z.object({
      id: z.number().int(),
      displayName: z.string(),
      timezone: z.string().describe("The zone to show the times in"),
    }),
    date: z.string().describe("The day listed, YYYY-MM-DD, in the site's zone"),
    visits: z
      .array(VisitSummary)
      .describe(
        "Visits on site at any time that day (signed in that day, or still there from before), that the caller may see, newest first",
      ),
  })
  .meta({ id: "VisitList" });
export type VisitList = z.infer<typeof VisitList>;

export const VisitAnswerSummary = z
  .object({
    position: z.number().int().describe("Its place among the questions asked"),
    fieldType: FieldType,
    title: z.string().describe("The question, as it was worded"),
    value: z.string().describe("The answer, as text"),
  })
  .meta({ id: "VisitAnswerSummary" });

// Whether an arrival's email has gone: SENDING until it's sent (retries
// included), FAILED when it couldn't be (brief 4).
export const ToldEmail = z
  .enum(["SENDING", "SENT", "FAILED"])
  .meta({ id: "ToldEmail" });
export type ToldEmail = z.infer<typeof ToldEmail>;

// One person emailed of the arrival (brief 5, question 2).
export const VisitTold = z
  .object({
    name: z
      .string()
      .describe(
        "As HRT names them; the address emailed when HRT no longer has them",
      ),
    routeNote: z
      .string()
      .nullable()
      .describe(
        'How they were chosen, when it wasn\'t directly, e.g. "Sam Example away, so their backup"',
      ),
    email: ToldEmail,
  })
  .meta({ id: "VisitTold" });
export type VisitTold = z.infer<typeof VisitTold>;

// GET /api/visits/{id}.
export const VisitDetail = z
  .object({
    ...visitFields,
    deviceName: z.string().describe("The kiosk iPad it was signed in at"),
    latestLeave: z.iso
      .datetime()
      .nullable()
      .describe(
        "The latest its window can be set to end now (PATCH /api/visits/{id}/window): the site's next end-of-day sign-out, and no later than today there; null unless signed in",
      ),
    told: z
      .array(VisitTold)
      .describe(
        "Who was emailed of the arrival, in the order chosen, shown to anyone who may see the visit",
      ),
    answers: z
      .array(VisitAnswerSummary)
      .describe(
        "In the order asked; a photo is the visit's own, not an answer",
      ),
  })
  .meta({ id: "VisitDetail" });
export type VisitDetail = z.infer<typeof VisitDetail>;

// POST /api/visits/{id}/sign-out: the visit as it is after, and whether it
// was already signed out (by the visitor, someone else, or an earlier
// click), when nothing changed.
export const VisitSignOut = z
  .object({
    alreadySignedOut: z.boolean(),
    visit: VisitDetail,
  })
  .meta({ id: "VisitSignOut" });
export type VisitSignOut = z.infer<typeof VisitSignOut>;

// POST /api/visits/{id}/claim (brief 4, D3): the visit as it is after, and
// whether it was already claimed, by the caller or someone else
// (visit.claimedByName says who), when nothing changed.
export const VisitClaim = z
  .object({
    alreadyClaimed: z.boolean(),
    visit: VisitDetail,
  })
  .meta({ id: "VisitClaim" });
export type VisitClaim = z.infer<typeof VisitClaim>;

// PATCH /api/visits/{id}/window (brief 4, F1; D90): when the visitor will
// leave. They're signed out then (VISIT_WINDOW), unless they sign out
// first. The answer is the visit, with its new expectedOutAt.
export const VisitWindowRequest = z
  .strictObject({
    until: TimeOfDay.describe(
      "When they'll leave: today in the site's zone, still to come, and no later than the site's end-of-day sign-out",
    ),
  })
  .meta({ id: "VisitWindowRequest" });
export type VisitWindowRequest = z.infer<typeof VisitWindowRequest>;
