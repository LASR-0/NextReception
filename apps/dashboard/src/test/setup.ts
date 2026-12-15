import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { fakeEventSource } from "./event-source.js";

// Each component test starts from an empty page, the real fetch, a fake
// EventSource (happy-dom has none, and a test sends its own messages) and
// nothing stored, in the system's colour mode: what one test rendered,
// stubbed, remembered or picked never reaches the next.
beforeEach(() => {
  fakeEventSource();
  document.documentElement.setAttribute("data-color-mode", "auto");
});

// SelectPanel announces through Primer's <live-region> element. Under
// Node that package gives its server build, which defines the element for
// server rendering only, so happy-dom never upgrades it: this stand-in
// takes the announcements and says nothing.
if (customElements.get("live-region") === undefined) {
  customElements.define(
    "live-region",
    class extends HTMLElement {
      announce() {
        return Object.assign(Promise.resolve(), { cancel: () => undefined });
      }
      announceFromElement() {
        return this.announce();
      }
      clear() {
        // Nothing said, so nothing to clear.
      }
    },
  );
}

// A find or waitFor waits up to 5 seconds, not 1: the whole suite runs
// the API's database tests alongside, and a busy machine renders slowly.
configure({ asyncUtilTimeout: 5_000 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});
