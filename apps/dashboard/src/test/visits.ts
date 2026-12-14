import type { VisitDetail, VisitSummary } from "@nextreception/contract";

// Visits for the dashboard's tests. Every visitor, host and company is
// invented.

// 9:05 am on Monday 14 December 2026 in Brisbane.
export const MONDAY_MORNING = "2026-12-13T23:05:00Z";

let nextId = 0;
export function aVisit(fields: Partial<VisitSummary> = {}): VisitSummary {
  nextId += 1;
  return {
    id: nextId,
    siteId: 1,
    visitorName: "Sam Visitor",
    visitorCompany: "Example Pty Ltd",
    buttonName: "Meetings",
    buttonLabel: "Here for a meeting",
    buttonType: "CHECK_IN",
    hostName: "Hal Example",
    courierName: null,
    status: "SIGNED_IN",
    signedInAt: MONDAY_MORNING,
    expectedOutAt: "2026-12-14T07:00:00Z",
    signedOutAt: null,
    signOutMethod: null,
    signedOutBy: null,
    claimedByName: null,
    claimedAt: null,
    anyoneTold: true,
    hasPhoto: false,
    canAct: true,
    ...fields,
  };
}

// A visit's details, as GET /api/visits/{id} gives them.
export function aVisitDetail(fields: Partial<VisitDetail> = {}): VisitDetail {
  return {
    ...aVisit(),
    deviceName: "Front desk",
    // 5:30 pm in Brisbane on Monday 14 December 2026.
    latestLeave: "2026-12-14T07:30:00Z",
    told: [],
    answers: [],
    ...fields,
  };
}
