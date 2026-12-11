import express, { type Request, type Response, Router } from "express";
import type { Database } from "../db.js";
import { createBurstAlert } from "../error-alert.js";
import type { HostLinkAction, VisitStatus } from "../generated/prisma/enums.js";
import { hashLinkToken } from "../host-links.js";
import {
  EXPIRED_LINK,
  LINK_PAGE_CSP,
  type LinkPage,
  NOT_READY,
  TOO_MANY,
  UNKNOWN_LINK,
  USED_LINK,
  VISIT_ENDED,
  WENT_WRONG,
  renderLinkPage,
} from "../link-pages.js";
import { type Logger, errorFields } from "../logger.js";
import { type Limit, RateLimiter } from "../rate-limit.js";

// The pages host links open (brief 4, D2): /links/<token>, reached through
// Caddy without forward auth, so nobody is signed in and the token is the
// only credential. It also stands in for the CSRF check: a page elsewhere
// can't post to a link it doesn't know. (Origin can't be used: with
// no-referrer, a browser sends a form's Origin as "null".)
//
// Opening a link (GET) never changes anything, as mail scanners and link
// previews open links before people do: it shows a page with one button,
// and the button (POST, back to the same link) acts. A link that's unknown,
// used, expired or for a visit that has ended says so and changes nothing.
// Each action's page and what its button does are its own (D3, D4, F1, G1).

// Per client address: a host taps a few links, not dozens.
export const LINK_LIMIT: Limit = {
  name: "links",
  limit: 30,
  windowMs: 60_000,
};

// A burst of unknown or expired tokens is an alert line, not an email
// (D92): someone guessing, or a scanner replaying old mail.
export const BAD_LINK_THRESHOLD = 20;
export const BAD_LINK_WINDOW_MS = 10 * 60 * 1000;
export const BAD_LINK_QUIET_MS = 60 * 60 * 1000;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

// A link as its action's page and button see it.
export interface OpenLink {
  id: number;
  action: HostLinkAction;
  personId: number;
  notificationId: number;
  visitId: number | null;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface LinkAction {
  // The page GET shows. It must change nothing.
  page: (link: OpenLink, now: Date) => Promise<LinkPage>;
  // What the button does, and the page that says so. A link that works
  // once is marked used here, in the same transaction as the change.
  act: (
    link: OpenLink,
    form: Record<string, string>,
    now: Date,
  ) => Promise<LinkPage>;
}

export type LinkActions = Partial<Record<HostLinkAction, LinkAction>>;

export interface LinkDependencies {
  db: Database;
  organisationName: string;
  logger: Logger;
  actions?: LinkActions;
  limiter?: RateLimiter;
  now?: () => Date;
}

type Found =
  { ok: true; link: OpenLink } | { ok: false; page: LinkPage; bad: boolean };

async function findLink(
  db: Database,
  token: string,
  now: Date,
): Promise<Found> {
  if (!TOKEN.test(token)) return { ok: false, page: UNKNOWN_LINK, bad: true };
  const row = await db.hostLink.findUnique({
    where: { tokenHash: hashLinkToken(token) },
    select: {
      id: true,
      action: true,
      personId: true,
      notificationId: true,
      visitId: true,
      expiresAt: true,
      usedAt: true,
      visit: { select: { status: true } },
    },
  });
  if (row === null) return { ok: false, page: UNKNOWN_LINK, bad: true };
  const { visit, ...link } = row;
  if (link.usedAt !== null) return { ok: false, page: USED_LINK, bad: false };
  const ended: VisitStatus = "SIGNED_OUT";
  if (visit?.status === ended) {
    return { ok: false, page: VISIT_ENDED, bad: false };
  }
  if (link.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, page: EXPIRED_LINK, bad: true };
  }
  return { ok: true, link };
}

// The fields a form posted, as plain strings; anything else is dropped.
function formOf(body: unknown): Record<string, string> {
  if (typeof body !== "object" || body === null) return {};
  return Object.fromEntries(
    Object.entries(body).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

export function linkRoutes({
  db,
  organisationName,
  logger,
  actions = {},
  limiter = new RateLimiter(logger),
  now = () => new Date(),
}: LinkDependencies): Router {
  const router = Router();
  const badLinks = createBurstAlert({
    logger,
    level: "warn",
    alert: "bad_links",
    message: "Many unknown or expired links opened",
    threshold: BAD_LINK_THRESHOLD,
    windowMs: BAD_LINK_WINDOW_MS,
    quietMs: BAD_LINK_QUIET_MS,
  });

  const send = (res: Response, page: LinkPage) => {
    res
      .status(page.status ?? 200)
      .setHeader("Content-Security-Policy", LINK_PAGE_CSP)
      .setHeader("X-Robots-Tag", "noindex, nofollow")
      .type("html")
      .send(renderLinkPage(page, organisationName));
  };

  // A form's fields, never compressed, and small.
  router.use(
    express.urlencoded({
      extended: false,
      inflate: false,
      limit: 1024,
      parameterLimit: 10,
    }),
  );

  const handle =
    (
      respond: (
        action: LinkAction,
        link: OpenLink,
        req: Request,
      ) => Promise<LinkPage>,
    ) =>
    async (req: Request<{ token: string }>, res: Response) => {
      const waitMs = limiter.take(LINK_LIMIT, req.ip ?? "unknown");
      if (waitMs > 0) {
        res.setHeader("Retry-After", String(Math.ceil(waitMs / 1000)));
        send(res, TOO_MANY);
        return;
      }
      try {
        const found = await findLink(db, req.params.token, now());
        if (!found.ok) {
          if (found.bad) badLinks.record();
          send(res, found.page);
          return;
        }
        const action = actions[found.link.action];
        if (action === undefined) {
          send(res, NOT_READY);
          return;
        }
        send(res, await respond(action, found.link, req));
      } catch (error) {
        logger.error("Link page failed", errorFields(error));
        send(res, WENT_WRONG);
      }
    };

  router.get(
    "/:token",
    handle((action, link) => action.page(link, now())),
  );
  router.post(
    "/:token",
    handle((action, link, req) => action.act(link, formOf(req.body), now())),
  );

  return router;
}
