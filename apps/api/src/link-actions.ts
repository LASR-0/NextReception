import { recordAudit } from "./audit.js";
import { claimVisit } from "./claims.js";
import type { Database, DatabaseClient } from "./db.js";
import { type LinkPage, UNKNOWN_LINK, VISIT_ENDED } from "./link-pages.js";
import { siteTime } from "./notification-emails.js";
import { PHOTO_MIME_TYPE, keptPhoto } from "./photos.js";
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
}

async function linkVisit(client: DatabaseClient, visitId: number) {
  return client.visit.findUnique({
    where: { id: visitId },
    select: {
      buttonType: true,
      visitorName: true,
      courierName: true,
      signedInAt: true,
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
      if (result.outcome === "claimed") onNotificationsQueued();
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
function signOutAction({ db }: LinkActionDependencies) {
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
        if (count === 0) return false;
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
        return true;
      });
      if (!signedOut) return VISIT_ENDED;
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

export function hostLinkActions(deps: LinkActionDependencies): LinkActions {
  return { CLAIM: claimAction(deps), SIGN_OUT: signOutAction(deps) };
}
