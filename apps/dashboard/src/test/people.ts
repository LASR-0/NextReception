import type { SitePerson } from "@nextreception/contract";

// People for the dashboard's tests. Every person, department and address
// is invented.

let nextId = 100;
export function aPerson(fields: Partial<SitePerson> = {}): SitePerson {
  nextId += 1;
  return {
    id: nextId,
    name: "Sam Example",
    departmentName: "Workshop",
    jobTitle: "Fitter",
    isActive: true,
    email: "sam.example@example.org",
    derivedEmail: "sam.example@example.org",
    emailOverridden: false,
    away: null,
    unavailable: null,
    backupPersonId: null,
    backupName: null,
    ...fields,
  };
}

export const awayFor = (firstDay: string, lastDay: string) => ({
  firstDay,
  lastDay,
  setVia: "DASHBOARD" as const,
  setBy: "alex.example@example.org",
});
