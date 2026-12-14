import type { RoutingWarnings, WarnedPerson } from "@nextreception/contract";

// Routing warnings for the dashboard's tests (brief 5, I1). Every site,
// person and wording is invented.

export const noWarnings: RoutingWarnings = {
  loops: [],
  deadEnds: [],
  buttons: [],
  departments: [],
};

export const warned = (
  id: number,
  name: string,
  siteId: number | null = 1,
): WarnedPerson => ({
  id,
  name,
  departmentName: "Facilities",
  locationName: siteId === null ? "Example Yard" : "Example North",
  isActive: true,
  siteId,
});

export const someWarnings = (
  fields: Partial<RoutingWarnings> = {},
): RoutingWarnings => ({
  loops: [{ people: [warned(51, "Lou Example"), warned(52, "Kim Example")] }],
  deadEnds: [
    { person: warned(53, "Ann Example"), reason: "away" },
    { person: warned(54, "Ola Example", null), reason: "no email address" },
  ],
  buttons: [
    {
      siteId: 1,
      siteName: "Example North",
      buttonId: 1,
      label: "Here for a meeting",
      problem: "FALLBACK_REACHES_NOBODY",
    },
  ],
  departments: [
    {
      siteId: 1,
      siteName: "Example North",
      departmentId: 31,
      name: "Facilities",
    },
  ],
  ...fields,
});
