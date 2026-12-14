import { describe, expect, test } from "vitest";
import { createLogger } from "./logger.js";
import { type VisitEvent, VisitEvents } from "./visit-events.js";

// The live updates' event bus (brief 5, B1).

const signedIn: VisitEvent = { visitId: 7, siteId: 1, change: "SIGNED_IN" };
const claimed: VisitEvent = { visitId: 7, siteId: 1, change: "CLAIMED" };

describe("the visit event bus", () => {
  test("tells every listener of each event, in order", () => {
    const bus = new VisitEvents();
    const first: VisitEvent[] = [];
    const second: VisitEvent[] = [];
    bus.subscribe((event) => first.push(event));
    bus.subscribe((event) => second.push(event));

    bus.publish(signedIn);
    bus.publish(claimed);

    expect(first).toEqual([signedIn, claimed]);
    expect(second).toEqual([signedIn, claimed]);
  });

  test("stops telling a listener once it unsubscribes", () => {
    const bus = new VisitEvents();
    const heard: VisitEvent[] = [];
    const unsubscribe = bus.subscribe((event) => heard.push(event));
    expect(bus.listenerCount).toBe(1);

    bus.publish(signedIn);
    unsubscribe();
    bus.publish(claimed);

    expect(heard).toEqual([signedIn]);
    expect(bus.listenerCount).toBe(0);
    // Twice is harmless.
    unsubscribe();
    expect(bus.listenerCount).toBe(0);
  });

  test("a listener that unsubscribes while it's told doesn't stop the others", () => {
    const bus = new VisitEvents();
    const heard: string[] = [];
    const unsubscribe = bus.subscribe(() => {
      heard.push("first");
      unsubscribe();
    });
    bus.subscribe(() => heard.push("second"));

    bus.publish(signedIn);
    bus.publish(claimed);

    expect(heard).toEqual(["first", "second", "second"]);
  });

  test("logs a listener that throws, and still tells the others", () => {
    const lines: string[] = [];
    const bus = new VisitEvents(
      createLogger({ level: "error", write: (line) => lines.push(line) }),
    );
    const heard: VisitEvent[] = [];
    bus.subscribe(() => {
      throw new Error("the stream closed");
    });
    bus.subscribe((event) => heard.push(event));

    bus.publish(signedIn);

    expect(heard).toEqual([signedIn]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      level: "error",
      msg: "A visit event listener failed",
      errorMessage: "the stream closed",
      visitId: 7,
      change: "SIGNED_IN",
    });
  });

  test("with no logger, a listener's error reaches the publisher", () => {
    const bus = new VisitEvents();
    bus.subscribe(() => {
      throw new Error("a bug");
    });
    expect(() => {
      bus.publish(signedIn);
    }).toThrow("a bug");
  });
});
