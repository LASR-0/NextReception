import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Each component test starts from an empty page, the real fetch and
// nothing stored: what one test rendered, stubbed or remembered never
// reaches the next.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});
