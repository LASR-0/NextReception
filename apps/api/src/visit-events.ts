import { errorFields, type Logger } from "./logger.js";

// The live updates' event bus (brief 5, B1; D107): in process, as there's
// one API process. Each change to a visit is published once it has
// committed, so a listener never hears of a change that rolled back, and
// asks the database what changed (with its access checks) rather than
// being told. An event carries ids and what happened only, never anything
// a visitor typed.
//
// Published by every change: a kiosk sign-in (deliveries included, as
// they're on the Visits page too) and sign-out, a claim and a window set by
// link or dashboard, a sign-out by link or dashboard, and the scheduler's
// sign-outs at a window's end or the end of the day. A change that changed
// nothing (signed out twice, claimed already) publishes nothing.

export type VisitChange = "signed_in" | "claimed" | "window_set" | "signed_out";

export interface VisitEvent {
  visitId: number;
  siteId: number;
  change: VisitChange;
}

export type VisitListener = (event: VisitEvent) => void;

export class VisitEvents {
  readonly #listeners = new Set<VisitListener>();
  readonly #logger: Logger | null;

  // A listener that throws is logged, and the others are still told.
  constructor(logger: Logger | null = null) {
    this.#logger = logger;
  }

  // Listens until the function it returns is called.
  subscribe(listener: VisitListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  get listenerCount(): number {
    return this.#listeners.size;
  }

  // Call only after the change's transaction has committed.
  publish(event: VisitEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch (error) {
        if (this.#logger === null) throw error;
        this.#logger.error("A visit event listener failed", {
          ...errorFields(error),
          visitId: event.visitId,
          change: event.change,
        });
      }
    }
  }
}

// For code given no bus (most tests): nobody listens.
export const noVisitEvents = () => new VisitEvents();
