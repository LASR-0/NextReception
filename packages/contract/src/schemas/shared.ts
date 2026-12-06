import { z } from "zod";

// Pieces the configuration's request and response schemas are built from
// (brief 2, section 4). A rule of our own is a refinement naming itself with
// `params: { rule }`, in its own words (see the API's parseBody). Its words
// can't name the field, since the same piece is used in many places; the
// error's `path` does that.
//
// None of these is a named schema: some are used nullable (a reminder time
// that's off), and a named schema mustn't be (swift-rules.ts).

// A local time of day, 24-hour "HH:MM", applied in the site's time zone.
export const TimeOfDay = z
  .string()
  .refine((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value), {
    error: "A time of day is 24-hour HH:MM, like 09:00 or 17:30.",
    params: { rule: "time_of_day" },
  })
  .meta({
    description: "A local time of day, 24-hour HH:MM",
    pattern: "^([01]\\d|2[0-3]):[0-5]\\d$",
    example: "17:30",
  });

// An IANA time zone name the runtime knows, e.g. "Australia/Brisbane", kept
// as written. Intl also takes UTC offsets such as "+10:00", which aren't
// zones (they never change for daylight saving), so a name must start with a
// letter. Intl's own spelling isn't used: it turns some current names into
// old ones ("Asia/Kolkata" into "Asia/Calcutta").
export const TimeZone = z
  .string()
  .max(64)
  .refine((value) => /^[A-Za-z]/.test(value) && isKnownTimeZone(value), {
    error: "That isn't a time zone name we know, like Australia/Brisbane.",
    params: { rule: "time_zone" },
  })
  .meta({
    description: "An IANA time zone name",
    example: "Australia/Brisbane",
  });

function isKnownTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

// Unicode's control characters (C0, DEL and C1).
const CONTROL = /\p{Cc}/u;
// Line breaks in any of their forms, so they can be told apart from the
// other control characters.
const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/u;
const LINE_BREAKS = /[\n\r\u0085\u2028\u2029]/gu;
// Characters that change how text around them is shown without showing
// themselves (D62): the bidirectional marks, overrides and isolates, which
// can make text read differently from what it holds, and the zero-width and
// invisible ones, which hide inside words.
const INVISIBLE =
  /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/u;

// Text an admin types: labels, descriptions, welcome text, notices. Shown on
// the kiosk and in emails, and always as plain text, never HTML. Trimmed
// first, then limited to `max` characters. Control characters and invisible
// formatting (D62) are refused. Line breaks are refused too, unless the
// field is `multiline`, where each is stored as "\n".
//
// For text that must not be empty, add `.min(1)`: it applies after the trim.
export function plainText({
  max,
  multiline = false,
}: {
  max: number;
  multiline?: boolean;
}) {
  return (
    z
      .string()
      .overwrite((value) =>
        multiline ? value.replace(/\r\n?|[\u0085\u2028\u2029]/gu, "\n") : value,
      )
      .trim()
      .max(max)
      .refine((value) => multiline || !LINE_BREAK.test(value), {
        error: "This can't have line breaks. Keep it to one line.",
        params: { rule: "line_break" },
      })
      // Line breaks are left to the rule above, so one gets one rule.
      .refine((value) => !CONTROL.test(value.replace(LINE_BREAKS, "")), {
        error:
          "This has a control character in it, which can't be shown. Type the text again rather than pasting it.",
        params: { rule: "control_character" },
      })
      .refine((value) => !INVISIBLE.test(value), {
        error:
          "This has an invisible formatting character in it, such as a zero-width space or a direction mark. Type the text again rather than pasting it.",
        params: { rule: "invisible_character" },
      })
  );
}

// A whole number from a fixed list, such as 30, 60 or 120 seconds. Written
// for OpenAPI as an integer enum, the form the Swift client turns into an
// enum (swift-rules.ts, number-choice); zod's own literal unions aren't.
export function integerChoice(values: readonly number[]) {
  const listed =
    values.length === 1
      ? String(values[0])
      : `${values.slice(0, -1).join(", ")} or ${String(values.at(-1))}`;
  return z
    .number()
    .int()
    .refine((value) => values.includes(value), {
      error: `Choose ${listed}.`,
      params: { rule: "not_allowed" },
    })
    .meta({ type: "integer", enum: [...values] });
}
