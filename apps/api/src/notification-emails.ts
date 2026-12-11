import type { DatabaseClient } from "./db.js";
import {
  type EmailBlock,
  type EmailBranding,
  type EmailContent,
  type Line,
  renderEmail,
} from "./email-layout.js";
import type { OutgoingMessage } from "./email.js";
import type { Notification } from "./generated/prisma/client.js";
import type { HostLinkAction } from "./generated/prisma/enums.js";
import { linkTimesFor, makeLinks } from "./host-links.js";
import type { Compose } from "./outbox.js";
import { responsibleFor } from "./reminders.js";

// Each notification's email, built when the outbox sends it (brief 4): the
// words come from the visit's snapshots, so an email reads as the visit was
// even if the button or host has changed since (data model rule 1).

// A time as people at the site read it, its zone named: "9:05 am AEST"
// (data model rule 4).
export function siteTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}

// What an arrival email says, as facts: the words are arrivalContent's.
export interface ArrivalFacts {
  delivery: boolean;
  visitorName: string;
  courierName: string | null;
  // The driver's message: the answer to the button's first text question.
  message: string;
  siteName: string;
  // When, as siteTime gives it.
  at: string;
}

// The buttons each arrival email has (D89): Claim, Sign out, Set when
// they'll leave and I'm away; a delivery, Claim and I'm away.
export const arrivalActions = (delivery: boolean): readonly HostLinkAction[] =>
  delivery
    ? ["CLAIM", "MARK_AWAY"]
    : ["CLAIM", "SIGN_OUT", "SET_WINDOW", "MARK_AWAY"];

const ACTION_LABELS: Record<HostLinkAction, string> = {
  CLAIM: "Claim this visitor",
  SIGN_OUT: "Sign them out",
  SET_WINDOW: "Set when they'll leave",
  MARK_AWAY: "I'm away",
};

// The arrival email (D89): who has arrived and where, then the buttons.
// Nothing else the visitor typed, and no photo (the claim page shows it).
// A delivery names its courier and gives the driver's message.
export function arrivalContent(
  to: string,
  facts: ArrivalFacts,
  urls: ReadonlyMap<HostLinkAction, string>,
): EmailContent {
  const { delivery, siteName: site, at } = facts;
  let headline: Line;
  const blocks: EmailBlock[] = [];
  if (delivery) {
    headline = [
      "A delivery from ",
      facts.courierName ?? "a courier",
      ` has arrived at ${site}`,
    ];
    blocks.push({ kind: "paragraph", text: `It came at ${at}.` });
    const message = facts.message.trim();
    if (message !== "") {
      blocks.push({
        kind: "paragraph",
        text: ["The driver's message: ", { typed: message }],
      });
    }
  } else {
    headline =
      facts.visitorName.trim() === ""
        ? `A visitor has arrived at ${site}`
        : [{ typed: facts.visitorName }, ` has arrived at ${site}`];
    blocks.push({ kind: "paragraph", text: `They signed in at ${at}.` });
  }
  blocks.push({
    kind: "actions",
    actions: arrivalActions(delivery).map((action) => {
      const url = urls.get(action);
      if (url === undefined) throw new Error(`No ${action} link was made`);
      return {
        label:
          delivery && action === "CLAIM"
            ? "Claim this delivery"
            : ACTION_LABELS[action],
        url,
      };
    }),
  });
  return { to, subject: headline, heading: headline, blocks };
}

async function arrival(
  client: DatabaseClient,
  n: Notification,
  branding: EmailBranding,
  now: Date,
): Promise<OutgoingMessage> {
  const { visitId, personId } = n;
  if (visitId === null || personId === null) {
    throw new Error("An arrival email needs its visit and person");
  }
  const visit = await client.visit.findUniqueOrThrow({
    where: { id: visitId },
    select: {
      siteId: true,
      buttonType: true,
      visitorName: true,
      courierName: true,
      signedInAt: true,
      site: { select: { displayName: true, timezone: true } },
      answers: {
        where: { fieldType: "TEXT" },
        orderBy: { position: "asc" },
        take: 1,
        select: { value: true },
      },
    },
  });
  const delivery = visit.buttonType === "DELIVERY";
  const urls = await makeLinks(
    client,
    { id: n.id, personId, visitId },
    arrivalActions(delivery),
    await linkTimesFor(client, visit, now),
    branding.publicOrigin,
  );
  return renderEmail(
    arrivalContent(
      n.toEmail,
      {
        delivery,
        visitorName: visit.visitorName,
        courierName: visit.courierName,
        message: visit.answers[0]?.value ?? "",
        siteName: visit.site.displayName,
        at: siteTime(visit.signedInAt, visit.site.timezone),
      },
      urls,
    ),
    branding,
  );
}

// What a "handled by" email says, as facts.
export interface HandledFacts {
  delivery: boolean;
  visitorName: string;
  courierName: string | null;
  // HRT's name for whoever claimed it.
  claimerName: string;
  siteName: string;
  // When it was claimed, as siteTime gives it; null if unknown.
  at: string | null;
}

// The "handled by" email (D3): to everyone else told of an arrival, once
// someone claims it. No buttons: there's nothing left for them to do.
export function handledContent(to: string, facts: HandledFacts): EmailContent {
  const { delivery, claimerName: claimer } = facts;
  const who: Line = delivery
    ? `the delivery from ${facts.courierName ?? "a courier"}`
    : facts.visitorName.trim() === ""
      ? "the visitor"
      : { typed: facts.visitorName };
  const headline: Line = [`${claimer} is looking after `, who];
  const at = facts.at === null ? "" : ` at ${facts.at}`;
  return {
    to,
    subject: headline,
    heading: headline,
    blocks: [
      {
        kind: "paragraph",
        text: `${claimer} claimed ${delivery ? "it" : "them"}${at}, at ${facts.siteName}, so you don't need to.`,
      },
    ],
  };
}

async function handledByOther(
  client: DatabaseClient,
  n: Notification,
  branding: EmailBranding,
): Promise<OutgoingMessage> {
  if (n.visitId === null) throw new Error("A handled email needs its visit");
  const visit = await client.visit.findUniqueOrThrow({
    where: { id: n.visitId },
    select: {
      buttonType: true,
      visitorName: true,
      courierName: true,
      claimedAt: true,
      claimedByPerson: { select: { firstName: true, lastName: true } },
      site: { select: { displayName: true, timezone: true } },
    },
  });
  return renderEmail(
    handledContent(n.toEmail, {
      delivery: visit.buttonType === "DELIVERY",
      visitorName: visit.visitorName,
      courierName: visit.courierName,
      claimerName:
        visit.claimedByPerson === null
          ? "Someone"
          : `${visit.claimedByPerson.firstName} ${visit.claimedByPerson.lastName}`,
      siteName: visit.site.displayName,
      at:
        visit.claimedAt === null
          ? null
          : siteTime(visit.claimedAt, visit.site.timezone),
    }),
    branding,
  );
}

// One visitor in a reminder.
export interface ReminderVisit {
  visitorName: string;
  // As siteTime gives them.
  signedInAt: string;
  leavesAt: string | null;
  urls: ReadonlyMap<HostLinkAction, string>;
}

export const REMINDER_ACTIONS: readonly HostLinkAction[] = [
  "SIGN_OUT",
  "SET_WINDOW",
];

// The daily reminder (F3; D100): the visitors someone is responsible for
// who are still signed in, each with Sign out and Set when they'll leave.
export function reminderContent(
  to: string,
  siteName: string,
  visits: readonly ReminderVisit[],
): EmailContent {
  const nameOf = (visit: ReminderVisit): Line =>
    visit.visitorName.trim() === ""
      ? "A visitor"
      : { typed: visit.visitorName };
  const [only] = visits;
  const headline: Line =
    visits.length === 1 && only !== undefined
      ? [nameOf(only), ` is still signed in at ${siteName}`].flat()
      : `${String(visits.length)} of your visitors are still signed in at ${siteName}`;
  return {
    to,
    subject: headline,
    heading: headline,
    blocks: [
      {
        kind: "paragraph",
        text: "If they've left, sign them out, so they're not on the evacuation list. If they're staying, set when they'll leave.",
      },
      ...visits.map((visit) => ({
        kind: "item" as const,
        title: nameOf(visit),
        detail:
          `Signed in at ${visit.signedInAt}.` +
          (visit.leavesAt === null
            ? ""
            : ` Expected to leave at ${visit.leavesAt}.`),
        actions: REMINDER_ACTIONS.map((action) => {
          const url = visit.urls.get(action);
          if (url === undefined) throw new Error(`No ${action} link was made`);
          return { label: ACTION_LABELS[action], url };
        }),
      })),
    ],
  };
}

async function reminder(
  client: DatabaseClient,
  n: Notification,
  branding: EmailBranding,
  now: Date,
): Promise<OutgoingMessage | null> {
  const { personId, siteId } = n;
  if (personId === null || siteId === null) {
    throw new Error("A reminder needs its person and site");
  }
  // Those signed in before the reminder's time and still signed in now.
  const visits = await client.visit.findMany({
    where: {
      siteId,
      status: "SIGNED_IN",
      signedInAt: { lt: n.createdAt },
      ...responsibleFor(personId),
    },
    orderBy: [{ signedInAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      siteId: true,
      visitorName: true,
      signedInAt: true,
      expectedOutAt: true,
      site: { select: { displayName: true, timezone: true } },
    },
  });
  const [first] = visits;
  if (first === undefined) return null;
  const zone = first.site.timezone;
  const listed: ReminderVisit[] = [];
  for (const visit of visits) {
    listed.push({
      visitorName: visit.visitorName,
      signedInAt: siteTime(visit.signedInAt, zone),
      leavesAt:
        visit.expectedOutAt === null
          ? null
          : siteTime(visit.expectedOutAt, zone),
      urls: await makeLinks(
        client,
        { id: n.id, personId, visitId: visit.id },
        REMINDER_ACTIONS,
        await linkTimesFor(client, visit, now),
        branding.publicOrigin,
      ),
    });
  }
  return renderEmail(
    reminderContent(n.toEmail, first.site.displayName, listed),
    branding,
  );
}

// What the offline-device email says, as facts.
export interface OfflineFacts {
  deviceName: string;
  siteName: string;
  // As siteTime gives it.
  lastSeen: string;
  // 0 to 1; null when the iPad didn't say.
  batteryLevel: number | null;
  isCharging: boolean | null;
}

// The offline-device email (H1; D95), to the alert recipients: which iPad,
// when it was last heard from, and what to check.
export function offlineContent(to: string, facts: OfflineFacts): EmailContent {
  const headline = `The kiosk iPad at ${facts.siteName} has stopped checking in`;
  const battery =
    facts.batteryLevel === null
      ? null
      : `Its battery was at ${String(Math.round(facts.batteryLevel * 100))}%${
          facts.isCharging === null
            ? ""
            : facts.isCharging
              ? ", charging"
              : ", not charging"
        }.`;
  return {
    to,
    subject: headline,
    heading: headline,
    blocks: [
      {
        kind: "paragraph",
        text: `${facts.deviceName} last checked in at ${facts.lastSeen}.${battery === null ? "" : ` ${battery}`}`,
      },
      {
        kind: "paragraph",
        text: "Visitors may not be able to sign in on it. Check that it's switched on, charging and on the Wi-Fi, with the sign-in app open. It starts checking in again on its own.",
      },
      {
        kind: "paragraph",
        text: "This email comes once each time it stops checking in.",
      },
    ],
  };
}

async function deviceOffline(
  client: DatabaseClient,
  n: Notification,
  branding: EmailBranding,
): Promise<OutgoingMessage | null> {
  if (n.deviceId === null) throw new Error("An offline email needs its device");
  const device = await client.device.findUniqueOrThrow({
    where: { id: n.deviceId },
    select: {
      name: true,
      lastSeenAt: true,
      batteryLevel: true,
      isCharging: true,
      offlineAlertSentAt: true,
      site: { select: { displayName: true, timezone: true } },
    },
  });
  // Back before the email went: nothing to say.
  if (device.offlineAlertSentAt === null || device.lastSeenAt === null) {
    return null;
  }
  return renderEmail(
    offlineContent(n.toEmail, {
      deviceName: device.name,
      siteName: device.site.displayName,
      lastSeen: siteTime(device.lastSeenAt, device.site.timezone),
      batteryLevel: device.batteryLevel,
      isCharging: device.isCharging,
    }),
    branding,
  );
}

// What an admin alert email says, as facts (H2; D92). Nothing in them is a
// name, an address or anything a visitor typed.
export type AdminAlertFacts =
  | { kind: "HRT_SYNC_FAILED"; message: string }
  | { kind: "BACKUP_FAILED" }
  // How many other emails failed for good in the day before the alert.
  | { kind: "EMAILS_FAILING"; failedCount: number }
  | {
      kind: "VISIT_REACHED_NOBODY";
      siteName: string;
      buttonLabel: string;
      delivery: boolean;
      // As siteTime gives it.
      signedIn: string;
    };

const ONCE_A_DAY =
  "Each kind of alert is emailed at most once a day, and no more than three alerts a day in all; the rest are only in the API's log.";

function alertWords(facts: AdminAlertFacts): {
  headline: string;
  paragraphs: string[];
} {
  switch (facts.kind) {
    case "HRT_SYNC_FAILED":
      return {
        headline: "The HRT sync failed",
        paragraphs: [
          facts.message,
          "Until a sync succeeds, people who join, leave or move in HRT aren't changed here, so a visitor's host may not be found or told. The sync tries again after 6 hours, or an admin can sync now in the dashboard.",
        ],
      };
    case "BACKUP_FAILED":
      return {
        headline: "The daily backup failed",
        paragraphs: [
          "The database couldn't be copied to the backups folder. The API tries again within the hour. Its log says why: look for backup_failed.",
        ],
      };
    case "EMAILS_FAILING": {
      const count = facts.failedCount;
      const emails = `${String(count)} ${count === 1 ? "email" : "emails"}`;
      return {
        headline: "Emails have been failing to send",
        paragraphs: [
          `In the day before this alert, ${emails} couldn't be sent, even after 5 tries. They won't be sent again, so hosts may have missed their visitors.`,
          "This email got through, so the mail relay is answering again. The API's log says what went wrong: look for notification_failed.",
        ],
      };
    }
    case "VISIT_REACHED_NOBODY":
      return {
        headline: `A ${facts.delivery ? "delivery" : "visitor"} at ${facts.siteName} reached nobody`,
        paragraphs: [
          facts.delivery
            ? `A delivery was signed in with ${facts.buttonLabel} at ${facts.signedIn}, and nobody could be told.`
            : `Someone signed in with ${facts.buttonLabel} at ${facts.signedIn}, and nobody could be told. They may still be waiting at reception.`,
          "Everyone it would have gone to was away or missing, the fallback group too. The dashboard's routing warnings show which buttons and departments reach nobody now.",
        ],
      };
  }
}

// An admin alert email (H2; D92), to the alert recipients.
export function adminAlertContent(
  to: string,
  facts: AdminAlertFacts,
  publicOrigin: string,
): EmailContent {
  const { headline, paragraphs } = alertWords(facts);
  return {
    to,
    subject: headline,
    heading: headline,
    blocks: [
      ...paragraphs.map((text): EmailBlock => ({ kind: "paragraph", text })),
      {
        kind: "actions",
        actions: [{ label: "Open the dashboard", url: `${publicOrigin}/` }],
      },
      { kind: "paragraph", text: ONCE_A_DAY },
    ],
  };
}

// The sync's message, from the alert's details.
function hrtMessage(details: string | null): string {
  const parsed: unknown = JSON.parse(details ?? "{}");
  return typeof parsed === "object" &&
    parsed !== null &&
    "message" in parsed &&
    typeof parsed.message === "string"
    ? parsed.message
    : "The sync didn't say why.";
}

async function adminAlert(
  client: DatabaseClient,
  n: Notification,
  branding: EmailBranding,
): Promise<OutgoingMessage> {
  const facts = await alertFacts(client, n);
  return renderEmail(
    adminAlertContent(n.toEmail, facts, branding.publicOrigin),
    branding,
  );
}

async function alertFacts(
  client: DatabaseClient,
  n: Notification,
): Promise<AdminAlertFacts> {
  switch (n.alertKind) {
    case "HRT_SYNC_FAILED":
      return { kind: n.alertKind, message: hrtMessage(n.details) };
    case "BACKUP_FAILED":
      return { kind: n.alertKind };
    case "EMAILS_FAILING":
      return {
        kind: n.alertKind,
        failedCount: await client.notification.count({
          where: {
            status: "FAILED",
            kind: { not: "ADMIN_ALERT" },
            createdAt: {
              gt: new Date(n.createdAt.getTime() - 24 * 60 * 60 * 1000),
              lte: n.createdAt,
            },
          },
        }),
      };
    case "VISIT_REACHED_NOBODY": {
      if (n.visitId === null) throw new Error("This alert needs its visit");
      const visit = await client.visit.findUniqueOrThrow({
        where: { id: n.visitId },
        select: {
          buttonLabel: true,
          buttonType: true,
          signedInAt: true,
          site: { select: { displayName: true, timezone: true } },
        },
      });
      return {
        kind: n.alertKind,
        siteName: visit.site.displayName,
        buttonLabel: visit.buttonLabel,
        delivery: visit.buttonType === "DELIVERY",
        signedIn: siteTime(visit.signedInAt, visit.site.timezone),
      };
    }
    case null:
      throw new Error("An admin alert needs its kind");
  }
}

export function createComposer(
  client: DatabaseClient,
  branding: EmailBranding,
  now: () => Date = () => new Date(),
): Compose {
  return async (n) => {
    switch (n.kind) {
      case "ARRIVAL":
        return arrival(client, n, branding, now());
      case "HANDLED_BY_OTHER":
        return handledByOther(client, n, branding);
      case "SIGN_OUT_REMINDER":
        return reminder(client, n, branding, now());
      case "DEVICE_OFFLINE":
        return deviceOffline(client, n, branding);
      case "ADMIN_ALERT":
        return adminAlert(client, n, branding);
    }
  };
}
