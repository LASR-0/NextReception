import { z } from "zod";
import { DATE, isCalendarDate } from "./sign-in.js";

// Away periods (brief 4, G1; D91): whole days, first to last inclusive, in
// the person's site's zone, ending on their own. While someone is away,
// the emails that would have gone to them go down their backup chain
// (D88). One at a time per person: setting one replaces any other. Anyone
// sets their own (up to 90 days ahead), from the dashboard or an email's
// I'm away link; admins set anyone's.

export const AWAY_DAYS_AHEAD = 90;

const CalendarDate = z
  .string()
  .refine(isCalendarDate, {
    error: "A date is YYYY-MM-DD, like 2026-12-08.",
    params: { rule: "calendar_date" },
  })
  .meta({ pattern: DATE.source, example: "2026-12-14" });

// Not a named schema: it's only used nullable, which the Swift client
// can't take from a named one (swift-rules.ts).
export const AwayPeriod = z.object({
  firstDay: z.string().describe("The first day away, YYYY-MM-DD"),
  lastDay: z.string().describe("The last day away, YYYY-MM-DD"),
  setVia: z
    .enum(["DASHBOARD", "EMAIL_LINK"])
    .describe("From the dashboard, or an email's I'm away link"),
  setBy: z.string().describe("The email of whoever set it"),
});
export type AwayPeriod = z.infer<typeof AwayPeriod>;

export const AwayStatus = z
  .object({
    personId: z.number().int(),
    away: AwayPeriod.nullable().describe(
      "Today's or a coming away period; null when there's none, or it has ended",
    ),
  })
  .meta({ id: "AwayStatus" });
export type AwayStatus = z.infer<typeof AwayStatus>;

export const SetAwayRequest = z
  .strictObject({
    firstDay: CalendarDate.describe(
      "The first day away, YYYY-MM-DD in the person's site's zone: today or later",
    ),
    lastDay: CalendarDate.describe(
      `The last day away: on or after the first, and at most ${String(AWAY_DAYS_AHEAD)} days from today`,
    ),
  })
  .meta({ id: "SetAwayRequest" });
export type SetAwayRequest = z.infer<typeof SetAwayRequest>;
