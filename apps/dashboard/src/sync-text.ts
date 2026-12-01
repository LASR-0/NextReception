import type { HrtSyncStatus } from "@nextreception/contract";

// What the People page says about the HRT sync. Kept apart from the
// component so the wording can be tested without a browser.

// A moment in the viewer's own time, e.g. "1 Dec 2026, 4:14 pm".
export function formatWhen(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(iso));
}

// The line under the page title.
export function lastSyncLine(status: HrtSyncStatus, timeZone?: string): string {
  if (status.running) return "Syncing from HRT…";
  if (status.lastSucceededAt === null) return "Not synced from HRT yet.";
  return `Synced from HRT on ${formatWhen(status.lastSucceededAt, timeZone)}.`;
}

// Who started the last run, in words.
export function startedBy(by: string): string {
  return by === "system" ? "the daily sync" : by;
}
