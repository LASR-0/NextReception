import type { DatabaseClient } from "./db.js";
import {
  type EmailBlock,
  type EmailBranding,
  type Line,
  renderEmail,
} from "./email-layout.js";
import type { OutgoingMessage } from "./email.js";
import type { Notification } from "./generated/prisma/client.js";
import type { HostLinkAction } from "./generated/prisma/enums.js";
import { linkTimesFor, makeLinks } from "./host-links.js";
import type { Compose } from "./outbox.js";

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

const VISITOR_ACTIONS: readonly HostLinkAction[] = [
  "CLAIM",
  "SIGN_OUT",
  "SET_WINDOW",
  "MARK_AWAY",
];
const DELIVERY_ACTIONS: readonly HostLinkAction[] = ["CLAIM", "MARK_AWAY"];

// The arrival email (D89): who has arrived and where, then the options:
// Claim, Sign out, Set when they'll leave and I'm away; a delivery, Claim
// and I'm away. Nothing else the visitor typed, and no photo (the claim
// page shows it). A delivery names its courier and gives the driver's
// message, the answer to the button's first text question.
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
  const site = visit.site.displayName;
  const at = siteTime(visit.signedInAt, visit.site.timezone);
  const delivery = visit.buttonType === "DELIVERY";
  const urls = await makeLinks(
    client,
    { id: n.id, personId, visitId },
    delivery ? DELIVERY_ACTIONS : VISITOR_ACTIONS,
    await linkTimesFor(client, visit, now),
    branding.publicOrigin,
  );
  const url = (action: HostLinkAction) => {
    const found = urls.get(action);
    if (found === undefined) throw new Error(`No ${action} link was made`);
    return found;
  };

  let headline: Line;
  const blocks: EmailBlock[] = [];
  if (delivery) {
    headline = [
      "A delivery from ",
      visit.courierName ?? "a courier",
      ` has arrived at ${site}`,
    ];
    blocks.push({ kind: "paragraph", text: `It came at ${at}.` });
    const message = visit.answers[0]?.value.trim() ?? "";
    if (message !== "") {
      blocks.push({
        kind: "paragraph",
        text: ["The driver's message: ", { typed: message }],
      });
    }
  } else {
    headline =
      visit.visitorName.trim() === ""
        ? `A visitor has arrived at ${site}`
        : [{ typed: visit.visitorName }, ` has arrived at ${site}`];
    blocks.push({ kind: "paragraph", text: `They signed in at ${at}.` });
  }
  blocks.push({
    kind: "actions",
    actions: delivery
      ? [
          { label: "Claim this delivery", url: url("CLAIM") },
          { label: "I'm away", url: url("MARK_AWAY") },
        ]
      : [
          { label: "Claim this visitor", url: url("CLAIM") },
          { label: "Sign them out", url: url("SIGN_OUT") },
          { label: "Set when they'll leave", url: url("SET_WINDOW") },
          { label: "I'm away", url: url("MARK_AWAY") },
        ],
  });

  return renderEmail(
    { to: n.toEmail, subject: headline, heading: headline, blocks },
    branding,
  );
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
      default:
        throw new Error(`No email is built for ${n.kind} yet`);
    }
  };
}
