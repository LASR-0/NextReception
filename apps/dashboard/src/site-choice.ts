import type { SiteChoice } from "@nextreception/contract";

// The site picker's choice (brief 5, A3). It starts at the site last chosen
// in this browser, else the person's own HRT location's site, else the
// first site by name; a site since removed is passed over. Null when
// there are no sites at all.
export function startingSite(
  sites: readonly SiteChoice[],
  remembered: number | null,
  own: number | null,
): SiteChoice | null {
  const find = (id: number | null) =>
    id === null ? undefined : sites.find((site) => site.id === id);
  return find(remembered) ?? find(own) ?? sites[0] ?? null;
}

const KEY = "nextreception.site";

// The site last chosen in this browser. A browser that won't keep it
// (storage turned off, or full) just starts from the person's own site
// each time.
export function rememberedSite(): number | null {
  try {
    const value = Number(window.localStorage.getItem(KEY));
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function rememberSite(id: number): void {
  try {
    window.localStorage.setItem(KEY, String(id));
  } catch {
    // Not kept: see rememberedSite.
  }
}
