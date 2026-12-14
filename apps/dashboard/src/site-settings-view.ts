import type { Site } from "@nextreception/contract";
import type { MenuOption } from "./MenuSelect.js";
import { zoneName } from "./times.js";

// What Kiosk setup's Site settings tab (brief 5, H2) shows, worked out
// from the site: the menus of times of day, the time zones to pick from,
// and the checks made before a setting is sent.

// A menu's value for a time that's off or not set, as the API's null.
export const NO_TIME = "none";

// A time of day, "HH:MM" in 24 hours as the API has it, as people read
// it: "5:30 pm". It's a time on any day, so no zone applies.
export function timeOfDayLabel(time: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(`2026-01-01T${time}:00Z`));
}

// The times a setting can be: every quarter hour of the day, as Visits'
// "Leaving at" offers them (C4), and the time it's set to if that's
// between them (a setup file can set any minute). `none`, when given,
// comes first as the way to have no time.
export function dayTimes(
  current: string | null,
  none?: string,
): MenuOption<string>[] {
  const times = new Set<string>();
  for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
    const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
    times.add(`${hours}:${String(minutes % 60).padStart(2, "0")}`);
  }
  if (current !== null) times.add(current);
  const options = [...times]
    .sort()
    .map((time) => ({ value: time, label: timeOfDayLabel(time) }));
  return none === undefined
    ? options
    : [{ value: NO_TIME, label: none }, ...options];
}

// One time zone to pick: its name and its short name now ("AEST").
export interface ZoneChoice {
  id: string;
  text: string;
  description: string;
}

// The browser's time zones, by name, with the site's own and its
// location's added if the browser lists them under other names. The API
// takes any name it knows, which includes the browser's.
export function zoneChoices(site: Site, now: Date): ZoneChoice[] {
  const names = new Set(Intl.supportedValuesOf("timeZone"));
  names.add(site.timezone);
  names.add(site.location.timezone);
  return [...names]
    .sort((a, b) => a.localeCompare(b, "en-AU"))
    .map((name) => ({
      id: name,
      text: name,
      description: zoneName(name, now),
    }));
}

// The zones whose name, or short name, has what's typed in it, ignoring
// case, spaces and underscores ("broken hill" finds Australia/Broken_Hill).
export function filterZones(
  zones: readonly ZoneChoice[],
  typed: string,
): ZoneChoice[] {
  const plain = (text: string) => text.toLowerCase().replaceAll(/[\s_]+/g, "");
  const wanted = plain(typed);
  if (wanted === "") return [...zones];
  return zones.filter(
    (zone) =>
      plain(zone.text).includes(wanted) ||
      plain(zone.description).includes(wanted),
  );
}

// Where the site's time zone comes from: its location's state in HRT, or
// set here when it's not that state's.
export function zoneSource(site: Site): string {
  const { location } = site;
  return site.timezone === location.timezone
    ? `From its location's state in HRT (${location.state}).`
    : `Set here: its location in HRT is in ${location.state}, which is ${location.timezone}.`;
}

// The returning-visitor days as typed: the number to send, or why it
// can't be. The API takes a whole number from 1 to 365.
export const RETURNING_DAYS_PROBLEM = "Enter a whole number from 1 to 365.";

export function returningDays(
  typed: string,
): { days: number } | { problem: string } {
  const text = typed.trim();
  if (!/^\d+$/.test(text)) return { problem: RETURNING_DAYS_PROBLEM };
  const days = Number(text);
  return days >= 1 && days <= 365
    ? { days }
    : { problem: RETURNING_DAYS_PROBLEM };
}
