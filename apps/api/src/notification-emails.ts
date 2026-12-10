import type { DatabaseClient } from "./db.js";
import {
  type EmailBlock,
  type EmailBranding,
  type Line,
  renderEmail,
} from "./email-layout.js";
import type { OutgoingMessage } from "./email.js";
import type { Notification } from "./generated/prisma/client.js";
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

// The arrival email (D89): who has arrived and where, then the options.
// Nothing else the visitor typed, and no photo (the claim page shows it).
// A delivery names its courier and gives the driver's message, the
// answer to the button's first text question.
async function arrival(
  client: DatabaseClient,
  n: Notification,
  branding: EmailBranding,
): Promise<OutgoingMessage> {
  if (n.visitId === null) throw new Error("An arrival email needs its visit");
  const visit = await client.visit.findUniqueOrThrow({
    where: { id: n.visitId },
    select: {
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

  let headline: Line;
  const blocks: EmailBlock[] = [];
  if (visit.buttonType === "DELIVERY") {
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

  return renderEmail(
    { to: n.toEmail, subject: headline, heading: headline, blocks },
    branding,
  );
}

export function createComposer(
  client: DatabaseClient,
  branding: EmailBranding,
): Compose {
  return async (n) => {
    switch (n.kind) {
      case "ARRIVAL":
        return arrival(client, n, branding);
      default:
        throw new Error(`No email is built for ${n.kind} yet`);
    }
  };
}
