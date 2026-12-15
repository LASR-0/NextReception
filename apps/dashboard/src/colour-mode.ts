// Light or dark (Luke, 15 Dec). The dashboard starts in the person's
// system setting: <html data-color-mode="auto"> (index.html) follows it, and
// so does the organisation's theme (D108). The header's toggle picks one
// instead, set on <html> and remembered in this browser.

export type ColourMode = "light" | "dark";

const KEY = "nextreception.colourMode";
const DARK_SYSTEM = "(prefers-color-scheme: dark)";

// The mode picked in this browser, if one was. A browser that won't keep
// it (storage turned off, or full) follows the system each time.
export function pickedMode(): ColourMode | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

// The system's mode, as the page shows it while nothing is picked.
export function systemMode(): ColourMode {
  return window.matchMedia(DARK_SYSTEM).matches ? "dark" : "light";
}

// The mode the page shows now.
export function shownMode(): ColourMode {
  return pickedMode() ?? systemMode();
}

// Calls back when the system's mode changes; returns a function to stop.
export function onSystemModeChange(changed: () => void): () => void {
  const query = window.matchMedia(DARK_SYSTEM);
  query.addEventListener("change", changed);
  return () => {
    query.removeEventListener("change", changed);
  };
}

// Shows a mode and remembers it.
export function pickMode(mode: ColourMode): void {
  try {
    window.localStorage.setItem(KEY, mode);
  } catch {
    // Not kept: see pickedMode.
  }
  showMode(mode);
}

// Shows the mode picked in this browser, if any, before the first render,
// so a dark page doesn't flash light.
export function showPickedMode(): void {
  const mode = pickedMode();
  if (mode !== null) showMode(mode);
}

function showMode(mode: ColourMode): void {
  document.documentElement.setAttribute("data-color-mode", mode);
}
