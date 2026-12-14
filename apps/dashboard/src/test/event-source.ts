import { vi } from "vitest";

// A fake EventSource for the live updates (C3): each page's stream, which
// a test opens, sends messages on and fails, as the API and the network
// would.
export class FakeEventSource extends EventTarget {
  static opened: FakeEventSource[] = [];
  closed = false;

  constructor(readonly url: string) {
    super();
    FakeEventSource.opened.push(this);
  }

  close() {
    this.closed = true;
  }

  // Sends a message with the event's name and JSON data.
  send(event: string, data: unknown = {}) {
    this.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) }));
  }

  fail() {
    this.dispatchEvent(new Event("error"));
  }

  // The streams open now.
  static open(): FakeEventSource[] {
    return FakeEventSource.opened.filter((source) => !source.closed);
  }
}

export function fakeEventSource(): void {
  FakeEventSource.opened = [];
  vi.stubGlobal("EventSource", FakeEventSource);
}
