import { AWAY_DAYS_AHEAD, isCalendarDate } from "@nextreception/contract";
import { recordAudit } from "./audit.js";
import { addDays, awayStatus, setAway, todayFor } from "./away.js";
import { claimVisit } from "./claims.js";
import type { Database, DatabaseClient } from "./db.js";
import { type LinkPage, UNKNOWN_LINK, VISIT_ENDED } from "./link-pages.js";
import { siteTime } from "./notification-emails.js";
import { PHOTO_MIME_TYPE, keptPhoto } from "./photos.js";
import { followChain, loadRoutingDirectory } from "./routing.js";
import { setVisitWindow } from "./visit-window.js";
import { type VisitEvents, noVisitEvents } from "./visit-events.js";
import type { LinkActions, OpenLink } from "./routes/links.js";

// What each host link's page shows and its button does (brief 4): Claim
// here (D3); Sign out, Set when they'll leave and I'm away join it (D4, F1,
// G1). Pages read the visit as it is now; names are HRT's, and what the
// visitor typed is only their name (D89), escaped by the page.

export interface LinkActionDependencies {
  db: Database;
  filesDir: string;
  // Told when an action queues emails, so the outbox sends them at once.
  onNotificationsQueued?: () => void;
  // Told of each change to a visit once it's committed (B1).
  visitEvents?: VisitEvents;
}

async function linkVisit(client: DatabaseClient, visitId: number) {
  return client.visit.findUnique({
    where: { id: visitId },
    select: {
      buttonType: true,
      visitorName: true,
      courierName: true,
      signedInAt: true,
      expectedOutAt: true,
      photoFileId: true,
      claimedByPersonId: true,
      claimedByPerson: { select: { firstName: true, lastName: true } },
      site: { select: { displayName: true, timezone: true } },
    },
  });
}
type LinkVisit = NonNullable<Awaited<ReturnType<typeof linkVisit>>>;

const isDelivery = (visit: LinkVisit) => visit.buttonType === "DELIVERY";
const thisOne = (visit: LinkVisit) =>
  isDelivery(visit) ? "this delivery" : "this visitor";
const them = (visit: LinkVisit) => (isDelivery(visit) ? "it" : "them");

// Who has arrived, as the arrival email said it.
function arrivedTitle(visit: LinkVisit): string {
  const site = visit.site.displayName;
  if (isDelivery(visit)) {
    return `A delivery from ${visit.courierName ?? "a courier"} has arrived at ${site}`;
  }
  const name = visit.visitorName.trim();
  return `${name === "" ? "A visitor" : name} has arrived at ${site}`;
}

function arrivedAt(visit: LinkVisit): string {
  const at = siteTime(visit.signedInAt, visit.site.timezone);
  return isDelivery(visit) ? `It came at ${at}.` : `They signed in at ${at}.`;
}

const claimerName = (visit: LinkVisit) =>
  visit.claimedByPerson === null
    ? "Someone"
    : `${visit.claimedByPerson.firstName} ${visit.claimedByPerson.lastName}`;

// The address a link's email went to: who used it, for the record.
async function linkHolder(client: DatabaseClient, link: OpenLink) {
  return (
    await client.notification.findUniqueOrThrow({
      where: { id: link.notificationId },
      select: { toEmail: true },
    })
  ).toEmail;
}

function claimAction({
  db,
  filesDir,
  onNotificationsQueued = () => undefined,
  visitEvents = noVisitEvents(),
}: LinkActionDependencies) {
  const photoOf = async (visit: LinkVisit, now: Date) => {
    const kept = await keptPhoto(db, filesDir, visit.photoFileId, now);
    return kept === null
      ? undefined
      : {
          dataUrl: `data:${PHOTO_MIME_TYPE};base64,${kept.jpeg.toString("base64")}`,
          alt: "The visitor's photo, taken as they signed in",
        };
  };

  const claimedPage = async (
    link: OpenLink,
    visit: LinkVisit,
    now: Date,
    justNow: boolean,
  ): Promise<LinkPage> => {
    if (visit.claimedByPersonId !== link.personId) {
      return {
        title: `${claimerName(visit)} has claimed ${thisOne(visit)}`,
        paragraphs: [
          arrivedTitle(visit) + ".",
          `They're looking after ${them(visit)}, so you don't need to.`,
        ],
      };
    }
    const photo = await photoOf(visit, now);
    return {
      title: justNow
        ? `You've claimed ${thisOne(visit)}`
        : `You've already claimed ${thisOne(visit)}`,
      paragraphs: [
        arrivedTitle(visit) + ".",
        arrivedAt(visit),
        ...(justNow
          ? ["Anyone else who was told is being emailed that it's handled."]
          : []),
      ],
      ...(photo === undefined ? {} : { photo }),
    };
  };

  return {
    page: async (link: OpenLink, now: Date): Promise<LinkPage> => {
      if (link.visitId === null) return UNKNOWN_LINK;
      const visit = await linkVisit(db, link.visitId);
      if (visit === null) return UNKNOWN_LINK;
      if (visit.claimedByPersonId !== null) {
        return claimedPage(link, visit, now, false);
      }
      const photo = await photoOf(visit, now);
      return {
        title: arrivedTitle(visit),
        paragraphs: [
          arrivedAt(visit),
          `Claim ${thisOne(visit)} to let anyone else who was told know you're looking after ${them(visit)}.`,
        ],
        ...(photo === undefined ? {} : { photo }),
        form: { submit: `Claim ${thisOne(visit)}` },
      };
    },

    act: async (
      link: OpenLink,
      _form: unknown,
      now: Date,
    ): Promise<LinkPage> => {
      const { visitId } = link;
      if (visitId === null) return UNKNOWN_LINK;
      const result = await db.$transaction(async (tx) => {
        const claim = await claimVisit(tx, {
          visitId,
          personId: link.personId,
          actor: await linkHolder(tx, link),
          via: "HOST_LINK",
          now,
        });
        // Claim works once (D99).
        if (claim.outcome === "claimed") {
          await tx.hostLink.updateMany({
            where: { id: link.id, usedAt: null },
            data: { usedAt: now },
          });
        }
        return claim;
      });
      if (result.outcome === "noVisit") return UNKNOWN_LINK;
      if (result.outcome === "signedOut") return VISIT_ENDED;
      if (result.outcome === "claimed") {
        onNotificationsQueued();
        visitEvents.publish({
          visitId,
          siteId: result.siteId,
          change: "CLAIMED",
        });
      }
      const visit = await linkVisit(db, visitId);
      if (visit === null) return UNKNOWN_LINK;
      return claimedPage(link, visit, now, result.outcome === "claimed");
    },
  };
}

// Sign out (D4): the visitor, now, recorded as HOST_LINK by the person the
// email went to, with an audit event naming the visit and nothing the
// visitor typed. It works once (D99); a visitor already signed out (by
// themselves, someone else or the end of the day) says so.
function signOutAction({
  db,
  visitEvents = noVisitEvents(),
}: LinkActionDependencies) {
  const visitorName = (visit: LinkVisit) =>
    visit.visitorName.trim() === "" ? "The visitor" : visit.visitorName;
  return {
    page: async (link: OpenLink): Promise<LinkPage> => {
      if (link.visitId === null) return UNKNOWN_LINK;
      const visit = await linkVisit(db, link.visitId);
      if (visit === null) return UNKNOWN_LINK;
      const name = visit.visitorName.trim();
      return {
        title: name === "" ? "Sign the visitor out?" : `Sign ${name} out?`,
        paragraphs: [
          `They signed in at ${siteTime(visit.signedInAt, visit.site.timezone)}, at ${visit.site.displayName}.`,
          "Do this once they've left, so they're not on the evacuation list.",
        ],
        form: { submit: "Sign them out" },
      };
    },

    act: async (
      link: OpenLink,
      _form: unknown,
      now: Date,
    ): Promise<LinkPage> => {
      const { visitId } = link;
      if (visitId === null) return UNKNOWN_LINK;
      const signedOut = await db.$transaction(async (tx) => {
        const actor = await linkHolder(tx, link);
        const { count } = await tx.visit.updateMany({
          where: { id: visitId, status: "SIGNED_IN" },
          data: {
            status: "SIGNED_OUT",
            signedOutAt: now,
            signOutMethod: "HOST_LINK",
            signedOutBy: actor,
          },
        });
        if (count === 0) return null;
        const { siteId } = await tx.visit.findUniqueOrThrow({
          where: { id: visitId },
          select: { siteId: true },
        });
        await recordAudit(tx, {
          actor,
          action: "visit.signed_out",
          entity: "Visit",
          entityId: visitId,
          summary: `Visit ${String(visitId)} signed out from a link in an email`,
          details: { siteId, method: "HOST_LINK" },
        });
        await tx.hostLink.updateMany({
          where: { id: link.id, usedAt: null },
          data: { usedAt: now },
        });
        return { siteId };
      });
      if (signedOut === null) return VISIT_ENDED;
      visitEvents.publish({
        visitId,
        siteId: signedOut.siteId,
        change: "SIGNED_OUT",
      });
      const visit = await linkVisit(db, visitId);
      if (visit === null) return UNKNOWN_LINK;
      return {
        title: `${visitorName(visit)} is signed out`,
        paragraphs: [
          `Signed out at ${siteTime(now, visit.site.timezone)}. Thanks.`,
        ],
      };
    },
  };
}

// A moment as a time of day at the site, HH:MM, as a time field takes it.
const timeField = (at: Date, timeZone: string) =>
  Temporal.Instant.fromEpochMilliseconds(at.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainTime()
    .toString({ smallestUnit: "minute" });

// Set when they'll leave (F1; D90): a time today, from a time field. The
// link works until it expires, so the window can be moved again; the
// visitor is signed out when it ends (F2), unless they sign out first.
function setWindowAction({
  db,
  visitEvents = noVisitEvents(),
}: LinkActionDependencies) {
  const formPage = (
    visit: LinkVisit,
    now: Date,
    entered: string | null,
    error?: string,
  ): LinkPage => {
    const name = visit.visitorName.trim();
    const zone = visit.site.timezone;
    const current =
      visit.expectedOutAt !== null &&
      visit.expectedOutAt.getTime() > now.getTime()
        ? visit.expectedOutAt
        : null;
    return {
      ...(error === undefined ? {} : { status: 400, error }),
      title: `When will ${name === "" ? "the visitor" : name} leave?`,
      paragraphs: [
        `They signed in at ${siteTime(visit.signedInAt, zone)}, at ${visit.site.displayName}.`,
        ...(current === null
          ? []
          : [`They're expected to leave at ${siteTime(current, zone)}.`]),
        "They'll be signed out at the time you set, unless they sign out first.",
      ],
      form: {
        fields: [
          {
            kind: "time",
            name: "until",
            label: "Leaving at",
            value:
              entered ?? (current === null ? "" : timeField(current, zone)),
          },
        ],
        submit: "Set the time",
      },
    };
  };

  return {
    page: async (link: OpenLink, now: Date): Promise<LinkPage> => {
      if (link.visitId === null) return UNKNOWN_LINK;
      const visit = await linkVisit(db, link.visitId);
      if (visit === null) return UNKNOWN_LINK;
      return formPage(visit, now, null);
    },

    act: async (
      link: OpenLink,
      form: Record<string, string>,
      now: Date,
    ): Promise<LinkPage> => {
      const { visitId } = link;
      if (visitId === null) return UNKNOWN_LINK;
      const until = (form.until ?? "").trim();
      const result = await db.$transaction(async (tx) =>
        setVisitWindow(tx, {
          visitId,
          until,
          actor: await linkHolder(tx, link),
          via: "HOST_LINK",
          now,
        }),
      );
      if (result.outcome === "noVisit") return UNKNOWN_LINK;
      if (result.outcome === "notSignedIn") return VISIT_ENDED;
      if (result.outcome === "set") {
        visitEvents.publish({
          visitId,
          siteId: result.siteId,
          change: "WINDOW_SET",
        });
      }
      const visit = await linkVisit(db, visitId);
      if (visit === null) return UNKNOWN_LINK;
      if (result.outcome === "invalid") {
        return formPage(visit, now, until, result.message);
      }
      const name = visit.visitorName.trim();
      return {
        title: `${name === "" ? "The visitor" : name} is expected to leave at ${siteTime(result.expectedOutAt, result.timezone)}`,
        paragraphs: [
          "They'll be signed out then, unless they sign out first. To change the time, open the link in the email again.",
        ],
      };
    },
  };
}

// A day as people read it: "Friday 12 December".
const dayName = (day: string) =>
  new Intl.DateTimeFormat("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));

// Who gets someone's emails while they're away: the first person down
// their backup chain who can be told today (D88), or nobody.
async function coverFor(
  client: DatabaseClient,
  personId: number,
  now: Date,
): Promise<string> {
  const directory = await loadRoutingDirectory(client, now);
  const backupId = directory.people.get(personId)?.backupPersonId ?? null;
  const reached = backupId === null ? null : followChain(directory, backupId);
  if (reached === null || reached.person.id === personId) {
    return "You have no backup who can take them, so each button's fallback group is told instead.";
  }
  return reached.passed.length === 0
    ? `They go to your backup, ${reached.person.name}.`
    : `They go to ${reached.person.name}, down your backup chain.`;
}

// I'm away (G1; D91): from today to the last day picked, up to 90 days
// ahead, replacing any other. The page says who gets their emails
// meanwhile. It works once.
function markAwayAction({ db }: LinkActionDependencies) {
  const formPage = async (
    link: OpenLink,
    today: string,
    now: Date,
    entered: string | null,
    error?: string,
  ): Promise<LinkPage> => {
    const { away } = await awayStatus(db, link.personId, today);
    return {
      ...(error === undefined ? {} : { status: 400, error }),
      title:
        away === null
          ? "Are you away?"
          : `You're away until ${dayName(away.lastDay)}`,
      paragraphs: [
        "While you're away, emails about your visitors go to someone else.",
        await coverFor(db, link.personId, now),
        "Pick your last day away. It starts today and ends on its own.",
      ],
      form: {
        fields: [
          {
            kind: "date",
            name: "lastDay",
            label: "Last day away",
            value: entered ?? away?.lastDay ?? today,
            min: today,
            max: addDays(today, AWAY_DAYS_AHEAD),
          },
        ],
        submit: "I'm away",
      },
    };
  };

  return {
    page: async (link: OpenLink, now: Date): Promise<LinkPage> => {
      const today = await todayFor(db, link.personId, now);
      if (today === null) return UNKNOWN_LINK;
      return formPage(link, today, now, null);
    },

    act: async (
      link: OpenLink,
      form: Record<string, string>,
      now: Date,
    ): Promise<LinkPage> => {
      const today = await todayFor(db, link.personId, now);
      if (today === null) return UNKNOWN_LINK;
      const lastDay = (form.lastDay ?? "").trim();
      if (!isCalendarDate(lastDay)) {
        return formPage(
          link,
          today,
          now,
          lastDay,
          "Pick a date, like 2026-12-14.",
        );
      }
      const result = await db.$transaction(async (tx) => {
        const set = await setAway(tx, {
          personId: link.personId,
          firstDay: today,
          lastDay,
          setVia: "EMAIL_LINK",
          setBy: await linkHolder(tx, link),
          now,
        });
        if (set.ok) {
          await tx.hostLink.updateMany({
            where: { id: link.id, usedAt: null },
            data: { usedAt: now },
          });
        }
        return set;
      });
      if (!result.ok) {
        if (result.problem === null) return UNKNOWN_LINK;
        return formPage(link, today, now, lastDay, result.problem.message);
      }
      return {
        title: `You're away until ${dayName(lastDay)}`,
        paragraphs: [
          await coverFor(db, link.personId, now),
          "It ends on its own. To come back sooner, end it in the dashboard.",
        ],
      };
    },
  };
}

export function hostLinkActions(deps: LinkActionDependencies): LinkActions {
  return {
    CLAIM: claimAction(deps),
    SIGN_OUT: signOutAction(deps),
    SET_WINDOW: setWindowAction(deps),
    MARK_AWAY: markAwayAction(deps),
  };
}
