// The IANA time zone Node knows by this name, spelt as Node spells it, or
// null for one it doesn't know.
export function timeZoneNamed(name: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-AU", {
      timeZone: name,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
