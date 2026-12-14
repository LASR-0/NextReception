import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { fakeEventSource } from "./event-source.js";

// Each component test starts from an empty page, the real fetch, a fake
// EventSource (happy-dom has none, and a test sends its own messages) and
// nothing stored: what one test rendered, stubbed or remembered never
// reaches the next.
beforeEach(() => {
  fakeEventSource();
});

// A find or waitFor waits up to 5 seconds, not 1: the whole suite runs
// the API's database tests alongside, and a busy machine renders slowly.
configure({ asyncUtilTimeout: 5_000 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});
