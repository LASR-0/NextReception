import { expect, test, vi } from "vitest";
import {
  pickMode,
  pickedMode,
  showPickedMode,
  shownMode,
} from "./colour-mode.js";

// Light or dark: the system's until one is picked in this browser.

const colourMode = () =>
  document.documentElement.getAttribute("data-color-mode");

function systemIs(mode: "light" | "dark") {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-color-scheme: dark)" && mode === "dark",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

test("with nothing picked, the system's mode shows", () => {
  systemIs("dark");
  expect(pickedMode()).toBeNull();
  expect(shownMode()).toBe("dark");

  showPickedMode();
  expect(colourMode()).toBe("auto");
});

test("a mode picked shows over the system's, and is shown again on the next visit", () => {
  systemIs("dark");
  pickMode("light");
  expect(colourMode()).toBe("light");
  expect(shownMode()).toBe("light");

  document.documentElement.setAttribute("data-color-mode", "auto");
  showPickedMode();
  expect(colourMode()).toBe("light");
});

test("anything else stored is passed over", () => {
  window.localStorage.setItem("nextreception.colourMode", "sepia");
  systemIs("light");
  expect(pickedMode()).toBeNull();
  expect(shownMode()).toBe("light");
});
