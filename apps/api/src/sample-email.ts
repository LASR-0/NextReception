import { z } from "zod";
import {
  type EmailBranding,
  type EmailContent,
  renderEmail,
} from "./email-layout.js";
import type { Channel, OutgoingMessage } from "./email.js";
import type { HostLinkAction } from "./generated/prisma/enums.js";
import { linkUrl, newLinkToken } from "./host-links.js";
import {
  arrivalActions,
  arrivalContent,
  handledContent,
  siteTime,
} from "./notification-emails.js";

// The sample-email command (brief 4, leads 1 and 2): sends one of each
// email NextReception sends hosts so far, built by the same code as the
// real ones, to an address given, through the relay configured. It checks
// that the relay takes NextReception's mail, and shows how the emails look
// in Outlook, on the desktop and a phone. The visit is invented; its
// buttons have well-formed tokens that no link has, so they open the
// "This link doesn't work" page, which shows they reach NextReception
// through Caddy without a sign-in. Nothing is written to the database.

export const SAMPLE_EMAIL_USAGE = `Usage: sample-email --to <address> [--zone <IANA time zone>]

Sends three sample emails (a visitor's arrival, a delivery's arrival, and
"someone is looking after them") to the address, through the relay in the
API's settings (SMTP_HOST and the rest). Outside production they go to
MAIL_REDIRECT_TO instead, as every email does. Times are shown in the zone
given (UTC if none).`;

// What a visitor or driver might type: a phone number, an address and a
// web address, which an email app mustn't make into links.
const SAMPLE = {
  visitorName: "Alex Sample (alex.sample@example.com)",
  courierName: "Example Freight",
  message: "Call 0400 000 000 or see www.example.com/track before 5pm",
  siteName: "Sample Site",
  claimerName: "Sam Example",
};

function sampleLinks(
  publicOrigin: string,
  actions: readonly HostLinkAction[],
): Map<HostLinkAction, string> {
  return new Map(
    actions.map((action) => [
      action,
      linkUrl(publicOrigin, newLinkToken().token),
    ]),
  );
}

const asSample = (content: EmailContent): EmailContent => ({
  ...content,
  subject: [
    "Sample: ",
    ...(Array.isArray(content.subject) ? content.subject : [content.subject]),
  ],
});

export function sampleEmails(
  to: string,
  branding: EmailBranding,
  timeZone: string,
  now: Date,
): OutgoingMessage[] {
  const at = siteTime(now, timeZone);
  return [
    arrivalContent(
      to,
      {
        delivery: false,
        visitorName: SAMPLE.visitorName,
        courierName: null,
        message: "",
        siteName: SAMPLE.siteName,
        at,
      },
      sampleLinks(branding.publicOrigin, arrivalActions(false)),
    ),
    arrivalContent(
      to,
      {
        delivery: true,
        visitorName: "",
        courierName: SAMPLE.courierName,
        message: SAMPLE.message,
        siteName: SAMPLE.siteName,
        at,
      },
      sampleLinks(branding.publicOrigin, arrivalActions(true)),
    ),
    handledContent(to, {
      delivery: false,
      visitorName: SAMPLE.visitorName,
      courierName: null,
      claimerName: SAMPLE.claimerName,
      siteName: SAMPLE.siteName,
      at,
    }),
  ].map((content) => renderEmail(asSample(content), branding));
}

const Args = z.object({
  to: z.email(),
  zone: z
    .string()
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en-AU", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    })
    .default("UTC"),
});

function parseArgs(argv: readonly string[]): z.infer<typeof Args> | null {
  const values: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (
      (flag !== "--to" && flag !== "--zone") ||
      value === undefined ||
      flag.slice(2) in values
    ) {
      return null;
    }
    values[flag.slice(2)] = value;
  }
  const parsed = Args.safeParse(values);
  return parsed.success ? parsed.data : null;
}

export interface SampleEmailDependencies {
  // Null when email is off (no SMTP_HOST).
  channel: Channel | null;
  branding: EmailBranding;
  now?: Date;
}

export async function sampleEmailCommand(
  argv: readonly string[],
  { channel, branding, now = new Date() }: SampleEmailDependencies,
  io: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    io.err(SAMPLE_EMAIL_USAGE);
    return 2;
  }
  if (channel === null) {
    io.err(
      "Email is off: set SMTP_HOST and MAIL_FROM (and outside production MAIL_REDIRECT_TO) in the API's settings.",
    );
    return 1;
  }
  for (const message of sampleEmails(args.to, branding, args.zone, now)) {
    try {
      await channel.send(message);
      io.out(`Sent: ${message.subject}`);
    } catch (error) {
      const { code, responseCode } = error as {
        code?: unknown;
        responseCode?: unknown;
      };
      io.err(
        `Not sent: ${message.subject}\n  ${error instanceof Error ? error.message : String(error)}${
          typeof code === "string" ? `\n  code: ${code}` : ""
        }${typeof responseCode === "number" ? `\n  relay's answer: ${String(responseCode)}` : ""}`,
      );
      return 1;
    }
  }
  return 0;
}
