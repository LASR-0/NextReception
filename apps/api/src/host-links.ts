import { createHash, randomBytes } from "node:crypto";
import type { DatabaseClient } from "./db.js";
import type { HostLinkAction } from "./generated/prisma/enums.js";
import { publishedSetup } from "./publish.js";
import { readNumberSetting } from "./settings.js";
import { nextEndOfDay } from "./sign-in.js";

// The buttons in an email (brief 4, D1): each a link made when the email is
// sent, for one person, one action and (but for I'm away) one visit. The
// token, 32 random bytes, is only in the email; the database keeps its
// SHA-256, so a copy of the database opens nothing.

export const AWAY_LINK_DAYS = 7;

export const hashLinkToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

// A token as it goes in a URL: 43 characters of base64url.
export function newLinkToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashLinkToken(token) };
}

export const linkUrl = (publicOrigin: string, token: string): string =>
  `${publicOrigin}/links/${token}`;

// When each kind of link stops working (D99): Claim after
// CLAIM_LINK_MINUTES; Sign out and Set when they'll leave at the site's
// end-of-day sign-out on the visit's day; I'm away after 7 days. Any link
// for a visit also stops when the visit ends, which is checked when it's
// used.
export interface LinkTimes {
  now: Date;
  claimMinutes: number;
  endOfDay: Date;
}

export function linkExpiry(action: HostLinkAction, times: LinkTimes): Date {
  switch (action) {
    case "CLAIM":
      return new Date(times.now.getTime() + times.claimMinutes * 60_000);
    case "SIGN_OUT":
    case "SET_WINDOW":
      return times.endOfDay;
    case "MARK_AWAY":
      return new Date(times.now.getTime() + AWAY_LINK_DAYS * 86_400_000);
  }
}

// The times a visit's links are made with.
export async function linkTimesFor(
  client: DatabaseClient,
  visit: { siteId: number; signedInAt: Date },
  now: Date,
): Promise<LinkTimes> {
  const published = await publishedSetup(client, visit.siteId);
  const site =
    published?.setup.settings ??
    (await client.site.findUniqueOrThrow({
      where: { id: visit.siteId },
      select: { timezone: true, endOfDaySignOut: true },
    }));
  return {
    now,
    claimMinutes: await readNumberSetting(client, "CLAIM_LINK_MINUTES"),
    endOfDay: nextEndOfDay(visit.signedInAt, site),
  };
}

// Makes one link per action for the person a notification went to, and
// gives each one's URL.
export async function makeLinks(
  client: DatabaseClient,
  notification: { id: number; personId: number; visitId: number },
  actions: readonly HostLinkAction[],
  times: LinkTimes,
  publicOrigin: string,
): Promise<Map<HostLinkAction, string>> {
  const urls = new Map<HostLinkAction, string>();
  for (const action of actions) {
    const { token, tokenHash } = newLinkToken();
    await client.hostLink.create({
      data: {
        tokenHash,
        notificationId: notification.id,
        personId: notification.personId,
        visitId: action === "MARK_AWAY" ? null : notification.visitId,
        action,
        expiresAt: linkExpiry(action, times),
      },
    });
    urls.set(action, linkUrl(publicOrigin, token));
  }
  return urls;
}
