import type { Request, RequestHandler, Response } from "express";
import { HttpError } from "./errors.js";
import type { Logger } from "./logger.js";

// Rate limits for the kiosk API (architecture, security section; D72): a
// small limiter of our own, in memory, so no dependency. The API runs as one
// process, so memory is the whole picture; a restart forgets every count,
// which only ever lets a little more through.
//
// Each key (a device, say) has an allowance of `limit` requests that refills
// steadily over `windowMs`: a token bucket. Unlike counting per calendar
// minute, it never lets twice the limit through either side of a minute's
// end. A refused request is answered 429 with Retry-After.

export interface Limit {
  // The name in log lines, e.g. "kiosk.signIn".
  name: string;
  limit: number;
  windowMs: number;
}

// D72, per device. Every kiosk route counts against `kiosk`, and the routes
// named also against their own.
export const KIOSK_LIMITS = {
  kiosk: { name: "kiosk", limit: 300, windowMs: 60_000 },
  signIn: { name: "kiosk.signIn", limit: 30, windowMs: 60_000 },
  lookup: { name: "kiosk.lookup", limit: 10, windowMs: 60_000 },
  search: { name: "kiosk.search", limit: 120, windowMs: 60_000 },
} as const satisfies Record<string, Limit>;

interface Bucket {
  tokens: number;
  at: number;
  limit: Limit;
  // Whether this key has been refused since it was last let through, so a
  // burst logs one line rather than one a request.
  refused: boolean;
}

// Buckets that have refilled are dropped once there are this many, so a
// stream of new keys can't grow the map for ever.
const PRUNE_AT = 10_000;

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  // Takes one request from the key's allowance under `limit`. Returns 0 if
  // it's allowed, otherwise the milliseconds until one would be.
  take(limit: Limit, key: string): number {
    const now = this.now();
    const id = `${limit.name}\u0000${key}`;
    const bucket = this.buckets.get(id) ?? {
      tokens: limit.limit,
      at: now,
      limit,
      refused: false,
    };
    const perMs = limit.limit / limit.windowMs;
    bucket.tokens = Math.min(
      limit.limit,
      bucket.tokens + Math.max(0, now - bucket.at) * perMs,
    );
    bucket.at = now;

    let waitMs = 0;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      bucket.refused = false;
    } else {
      waitMs = Math.ceil((1 - bucket.tokens) / perMs);
      if (!bucket.refused) {
        // The limit's name only: the key may be a device or an address.
        this.logger.warn("Rate limit reached", { limit: limit.name });
      }
      bucket.refused = true;
    }

    this.buckets.set(id, bucket);
    if (this.buckets.size > PRUNE_AT) this.prune(now);
    return waitMs;
  }

  // How many keys it's holding, for tests.
  get size(): number {
    return this.buckets.size;
  }

  private prune(now: number): void {
    for (const [id, bucket] of this.buckets) {
      const perMs = bucket.limit.limit / bucket.limit.windowMs;
      if (bucket.tokens + (now - bucket.at) * perMs >= bucket.limit.limit) {
        this.buckets.delete(id);
      }
    }
  }
}

// Middleware: each request takes one from every limit given, for the key
// `keyOf` names (null: the request isn't limited here). A request refused
// by any limit is answered 429, with Retry-After in whole seconds.
export function rateLimit(
  limiter: RateLimiter,
  limits: readonly Limit[],
  keyOf: (req: Request, res: Response) => string | null,
): RequestHandler {
  return (req, res, next) => {
    const key = keyOf(req, res);
    if (key === null) {
      next();
      return;
    }
    // Every limit takes its share, so a refused burst still counts.
    const waitMs = Math.max(...limits.map((limit) => limiter.take(limit, key)));
    if (waitMs > 0) {
      res.setHeader("Retry-After", String(Math.ceil(waitMs / 1000)));
      next(new HttpError("too_many_requests"));
      return;
    }
    next();
  };
}
