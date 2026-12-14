// Times as the dashboard shows them: always in a site's own time zone
// (data model rule 4), never the browser's, so reception in Perth and an
// admin in Sydney see a Perth visit at the same time. Australian English:
// "9:05 am", "Mon, 14 Dec 2026". The zone is an IANA name, as the API gives
// it (a site's `timezone`).

const formatter = (options: Intl.DateTimeFormatOptions, timeZone: string) =>
  new Intl.DateTimeFormat("en-AU", { ...options, timeZone });

const asDate = (at: string | Date) =>
  typeof at === "string" ? new Date(at) : at;

// The time of day, e.g. "9:05 am".
export const formatTime = (at: string | Date, timeZone: string): string =>
  formatter({ timeStyle: "short" }, timeZone).format(asDate(at));

// The day, e.g. "Mon, 14 Dec 2026".
export const formatDay = (at: string | Date, timeZone: string): string =>
  formatter(
    { weekday: "short", day: "numeric", month: "short", year: "numeric" },
    timeZone,
  ).format(asDate(at));

// The day, without the weekday, e.g. "14 Dec 2026".
export const formatShortDay = (at: string | Date, timeZone: string): string =>
  formatter({ dateStyle: "medium" }, timeZone).format(asDate(at));

// A moment, e.g. "14 Dec 2026, 9:05 am".
export const formatMoment = (at: string | Date, timeZone: string): string =>
  formatter({ dateStyle: "medium", timeStyle: "short" }, timeZone).format(
    asDate(at),
  );

// The zone's short name at that moment, e.g. "AEST", or "AEDT" in summer,
// for a header or a time that could be read as another site's.
export function zoneName(timeZone: string, at: string | Date): string {
  const part = formatter({ timeZoneName: "short" }, timeZone)
    .formatToParts(asDate(at))
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}

// The calendar day in the zone at that moment, as YYYY-MM-DD: what the
// Visits page asks the API for (its `date`).
export function dayIn(timeZone: string, at: string | Date): string {
  const parts = formatter(
    { year: "numeric", month: "2-digit", day: "2-digit" },
    timeZone,
  ).formatToParts(asDate(at));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// A calendar day as YYYY-MM-DD, written out for a page's header, e.g.
// "Monday 14 December 2026". It's a day, not a moment, so no zone applies.
export function formatDate(date: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(",", "");
}

// A calendar day as YYYY-MM-DD, short, for a status or a note, e.g.
// "Fri 18 Dec".
export function formatShortDate(date: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(",", "");
}

// A calendar day as YYYY-MM-DD, some days on (or back, for a negative
// number).
export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

// The place a zone is named after, for "times in Perth time":
// "Australia/Broken_Hill" is "Broken Hill".
export const zoneCity = (timeZone: string): string =>
  (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ");

// A moment as a time field's value in the zone, 24-hour HH:MM, e.g.
// "17:00": what a time input shows and the API's window takes.
export const timeField = (at: string | Date, timeZone: string): string =>
  formatter(
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
    timeZone,
  ).format(asDate(at));
