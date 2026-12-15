import type {
  VisitClaim,
  VisitDetail,
  VisitList,
  VisitSignOut,
  VisitSummary,
  VisitsQuery,
} from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import { VISIT_SIGNED_OUT, claimVisit, personForEmail } from "./claims.js";
import type { Database, DatabaseClient } from "./db.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";
import { keptPhoto } from "./photos.js";
import { siteClock } from "./publish.js";
import { DELIVERY_NOT_SIGNED_IN, NO_SITE, NO_VISIT } from "./routes/path-id.js";
import { type VisitAccess, accessFields } from "./visit-access.js";
import { latestLeave, setVisitWindow } from "./visit-window.js";

// Visits in the dashboard (brief 3, F3), each limited to what the caller
// may see (visit-access.ts, D69). A visit they may not see is answered as
// if it didn't exist, so its id says nothing.

const summaryFields = {
  ...accessFields,
  id: true,
  visitorName: true,
  visitorCompany: true,
  buttonName: true,
  buttonLabel: true,
  buttonType: true,
  hostName: true,
  courierName: true,
  status: true,
  signedInAt: true,
  expectedOutAt: true,
  signedOutAt: true,
  signOutMethod: true,
  signedOutBy: true,
  claimedAt: true,
  claimedByPerson: { select: { firstName: true, lastName: true } },
  photo: { select: { deleteAfter: true } },
} as const satisfies Prisma.VisitSelect;

type VisitRow = Prisma.VisitGetPayload<{ select: typeof summaryFields }>;

const iso = (date: Date | null) => (date === null ? null : date.toISOString());

// For someone who may see a visit but not act on it (D96).
const notResponsible = (doing: string) =>
  `You can see this visit, but only whoever claimed it (until someone does, the people told it arrived), the site's wardens and admins can ${doing}.`;

function toSummary(visit: VisitRow, canAct: boolean, now: Date): VisitSummary {
  const photoAfter = visit.photo?.deleteAfter;
  return {
    id: visit.id,
    siteId: visit.siteId,
    visitorName: visit.visitorName,
    visitorCompany: visit.visitorCompany,
    buttonName: visit.buttonName,
    buttonLabel: visit.buttonLabel,
    buttonType: visit.buttonType,
    hostName: visit.hostName,
    courierName: visit.courierName,
    status: visit.status,
    signedInAt: visit.signedInAt.toISOString(),
    expectedOutAt: iso(visit.expectedOutAt),
    signedOutAt: iso(visit.signedOutAt),
    signOutMethod: visit.signOutMethod,
    signedOutBy: visit.signedOutBy,
    claimedByName:
      visit.claimedByPerson === null
        ? null
        : `${visit.claimedByPerson.firstName} ${visit.claimedByPerson.lastName}`,
    claimedAt: iso(visit.claimedAt),
    // The arrival notifications access reads (D96), sent or not: routing
    // chose someone, so someone should come.
    anyoneTold: visit.notifications.length > 0,
    // Kept while its row is short of deleteAfter; the photo route also
    // finds out if the file has gone.
    hasPhoto:
      visit.photo !== null &&
      (photoAfter === null ||
        photoAfter === undefined ||
        photoAfter.getTime() > now.getTime()),
    canAct,
  };
}

// Midnight starting a day, and the next, in a time zone.
function dayBounds(date: string, timeZone: string): { start: Date; end: Date } {
  const day = Temporal.PlainDate.from(date);
  const startOf = (d: Temporal.PlainDate) =>
    new Date(d.toZonedDateTime({ timeZone }).epochMilliseconds);
  return { start: startOf(day), end: startOf(day.add({ days: 1 })) };
}

// Today's date in a time zone, YYYY-MM-DD.
const todayIn = (timeZone: string, now: Date) =>
  Temporal.Instant.fromEpochMilliseconds(now.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .toString();

// A site's visits on a day in its time zone: every visit on site at any
// time that day (signed in that day, or before and not signed out until
// that day or later), newest first, that the caller may see.
export async function listVisits(
  client: DatabaseClient,
  access: VisitAccess,
  query: VisitsQuery,
  now = new Date(),
): Promise<VisitList> {
  const site = await client.site.findUnique({
    where: { id: query.siteId },
    select: { id: true, displayName: true, timezone: true },
  });
  if (site === null) {
    throw new HttpError("not_found", NO_SITE);
  }
  // The zone the site's day runs by: the published one, as the end-of-day
  // sign-out and the reminder go by, not one saved and not yet published.
  const { timezone } = await siteClock(client, site.id);
  const date = query.date ?? todayIn(timezone, now);
  const { start, end } = dayBounds(date, timezone);
  const rows = await client.visit.findMany({
    where: {
      siteId: site.id,
      signedInAt: { lt: end },
      OR: [
        { signedInAt: { gte: start } },
        { status: "SIGNED_IN" },
        { signedOutAt: { gte: start } },
      ],
      ...(query.status === undefined ? {} : { status: query.status }),
    },
    orderBy: [{ signedInAt: "desc" }, { id: "desc" }],
    select: summaryFields,
  });
  const visits = rows.flatMap((visit) => {
    const { canSee, canAct } = access.permissionsFor(visit);
    return canSee ? [toSummary(visit, canAct, now)] : [];
  });
  return { site: { ...site, timezone }, date, visits };
}

// A visit the caller may see, with its answers.
export async function getVisit(
  client: DatabaseClient,
  access: VisitAccess,
  id: number,
  now = new Date(),
): Promise<VisitDetail> {
  const visit = await client.visit.findUnique({
    where: { id },
    select: {
      ...summaryFields,
      signInDevice: { select: { name: true } },
      answers: {
        orderBy: { position: "asc" },
        select: { position: true, fieldType: true, title: true, value: true },
      },
      notifications: {
        where: { kind: "ARRIVAL" },
        orderBy: { id: "asc" },
        select: {
          personId: true,
          toEmail: true,
          routeNote: true,
          status: true,
          person: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  const permissions = visit === null ? null : access.permissionsFor(visit);
  if (visit === null || permissions?.canSee !== true) {
    throw new HttpError("not_found", NO_VISIT);
  }
  return {
    ...toSummary(visit, permissions.canAct, now),
    deviceName: visit.signInDevice.name,
    latestLeave:
      visit.status === "SIGNED_IN"
        ? latestLeave(now, await siteClock(client, visit.siteId)).toISOString()
        : null,
    told: visit.notifications.map((told) => ({
      name:
        told.person === null
          ? told.toEmail
          : `${told.person.firstName} ${told.person.lastName}`,
      routeNote: told.routeNote,
      email:
        told.status === "SENT" || told.status === "FAILED"
          ? told.status
          : "SENDING",
    })),
    answers: visit.answers,
  };
}

// A visit's photo, for anyone who may see the visit (D69), while it's
// kept: null when there's none.
export async function visitPhoto(
  client: DatabaseClient,
  filesDir: string,
  access: VisitAccess,
  id: number,
  now = new Date(),
): Promise<Buffer | null> {
  const visit = await client.visit.findUnique({
    where: { id },
    select: { ...accessFields, photoFileId: true },
  });
  if (visit === null || !access.permissionsFor(visit).canSee) {
    throw new HttpError("not_found", NO_VISIT);
  }
  return (
    (await keptPhoto(client, filesDir, visit.photoFileId, now))?.jpeg ?? null
  );
}

// Signs a visit out from the dashboard (F4), for someone who may act on it
// (D69): recorded as DASHBOARD, by their email, with an audit event that
// names the visit but nothing the visitor typed. Signing out a visit
// already signed out changes nothing, records nothing, and says so; of two
// clicks at once, one signs out. Someone who may only see the visit gets a
// 403; someone who may not see it, a 404 as for no visit.
export async function signOutVisit(
  db: Database,
  access: VisitAccess,
  id: number,
  actor: string,
  now = new Date(),
): Promise<VisitSignOut> {
  return db.$transaction(async (tx) => {
    const visit = await tx.visit.findUnique({
      where: { id },
      select: { ...accessFields, status: true },
    });
    const permissions = visit === null ? null : access.permissionsFor(visit);
    if (visit === null || permissions?.canSee !== true) {
      throw new HttpError("not_found", NO_VISIT);
    }
    if (!permissions.canAct) {
      throw new HttpError("forbidden", notResponsible("sign it out"));
    }
    if (visit.status === "DELIVERED") {
      throw new HttpError("conflict", DELIVERY_NOT_SIGNED_IN, [
        { path: "id", rule: "delivery_not_signed_in" },
      ]);
    }
    const { count } = await tx.visit.updateMany({
      where: { id, status: "SIGNED_IN" },
      data: {
        status: "SIGNED_OUT",
        signedOutAt: now,
        signOutMethod: "DASHBOARD",
        signedOutBy: actor,
      },
    });
    if (count > 0) {
      await recordAudit(tx, {
        actor,
        action: "visit.signed_out",
        entity: "Visit",
        entityId: id,
        summary: `Visit ${String(id)} signed out from the dashboard`,
        details: { siteId: visit.siteId },
      });
    }
    return {
      alreadySignedOut: count === 0,
      visit: await getVisit(tx, access, id, now),
    };
  });
}

// Claims a visit from the dashboard (brief 4, D3), for someone who may act
// on it (D69) and is one of HRT's people: the first claim wins (claims.ts).
// A visit already claimed changes nothing and says so, with who has it, to
// anyone who can see it: once claimed, only its claimer is responsible
// (D96), so the others told can no longer act on it.
export async function claimVisitFromDashboard(
  db: Database,
  access: VisitAccess,
  id: number,
  actor: string,
  now = new Date(),
): Promise<VisitClaim> {
  return db.$transaction(async (tx) => {
    const visit = await tx.visit.findUnique({
      where: { id },
      select: accessFields,
    });
    const permissions = visit === null ? null : access.permissionsFor(visit);
    if (visit === null || permissions?.canSee !== true) {
      throw new HttpError("not_found", NO_VISIT);
    }
    if (visit.claimedByPersonId !== null) {
      return {
        alreadyClaimed: true,
        visit: await getVisit(tx, access, id, now),
      };
    }
    if (!permissions.canAct) {
      throw new HttpError("forbidden", notResponsible("claim it"));
    }
    const personId = await personForEmail(tx, actor);
    if (personId === null) {
      throw new HttpError(
        "forbidden",
        "Only people in HRT can claim a visit, and your email doesn't match anyone active there.",
      );
    }
    const result = await claimVisit(tx, {
      visitId: id,
      personId,
      actor,
      via: "DASHBOARD",
      now,
    });
    if (result.outcome === "noVisit") {
      throw new HttpError("not_found", NO_VISIT);
    }
    if (result.outcome === "signedOut") {
      throw new HttpError("conflict", VISIT_SIGNED_OUT, [
        { path: "id", rule: "visit_signed_out" },
      ]);
    }
    return {
      alreadyClaimed: result.outcome === "already",
      visit: await getVisit(tx, access, id, now),
    };
  });
}

// Sets when a visitor will leave, from the dashboard (brief 4, F1), for
// someone who may act on the visit (D69): visit-window.ts has the rules.
export async function setVisitWindowFromDashboard(
  db: Database,
  access: VisitAccess,
  id: number,
  until: string,
  actor: string,
  now = new Date(),
): Promise<VisitDetail> {
  return db.$transaction(async (tx) => {
    const visit = await tx.visit.findUnique({
      where: { id },
      select: accessFields,
    });
    const permissions = visit === null ? null : access.permissionsFor(visit);
    if (visit === null || permissions?.canSee !== true) {
      throw new HttpError("not_found", NO_VISIT);
    }
    if (!permissions.canAct) {
      throw new HttpError(
        "forbidden",
        notResponsible("change when they'll leave"),
      );
    }
    const result = await setVisitWindow(tx, {
      visitId: id,
      until,
      actor,
      via: "DASHBOARD",
      now,
    });
    switch (result.outcome) {
      case "noVisit":
        throw new HttpError("not_found", NO_VISIT);
      case "notSignedIn":
        throw result.delivery
          ? new HttpError("conflict", DELIVERY_NOT_SIGNED_IN, [
              { path: "id", rule: "delivery_not_signed_in" },
            ])
          : new HttpError("conflict", VISITOR_LEFT, [
              { path: "id", rule: "visit_signed_out" },
            ]);
      case "invalid":
        throw new HttpError("bad_request", result.message, [
          { path: "until", rule: result.rule },
        ]);
      case "set":
        return getVisit(tx, access, id, now);
    }
  });
}

const VISITOR_LEFT =
  "The visitor has signed out, so there's no visit to change.";
