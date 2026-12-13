import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Each component test starts from an empty page with the real fetch: what
// one test rendered or stubbed never reaches the next.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
