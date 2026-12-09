// Names as the kiosk shows people it hasn't confirmed are who they say
// (brief 3, section 4): first name and last initial.

// The first word and the last word's initial, as "Sam P.". One word stays
// as it is.
export function shortName(fullName: string): string {
  const words = fullName.trim().split(/\s+/);
  const first = words[0] ?? "";
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  const initial = last === undefined ? undefined : Array.from(last)[0];
  return initial === undefined
    ? first
    : `${first} ${initial.toLocaleUpperCase("en-AU")}.`;
}

// Who a visit was to see, from its snapshot: a department by its name, a
// person shortened. Null when the button told its own people.
export function shortHostName(visit: {
  hostName: string | null;
  hostDepartmentId: number | null;
}): string | null {
  if (visit.hostName === null) return null;
  return visit.hostDepartmentId === null
    ? shortName(visit.hostName)
    : visit.hostName;
}
