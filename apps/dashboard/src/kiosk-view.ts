import type {
  ButtonFieldInput,
  HomeLayout,
  HostScope,
  Site,
} from "@nextreception/contract";
import type { MenuOption } from "./MenuSelect.js";
import { formatMoment } from "./times.js";

// What Kiosk setup says about a site's setup (brief 5, F1): whether it's
// published (D59), and the home screen's choices in words.

export interface PublishStatus {
  label: string;
  variant: "success" | "attention";
  description: string;
}

// Published, with changes since, or never: what the iPads show now.
export function publishStatus(site: Site): PublishStatus {
  if (site.publishedAt === null) {
    return {
      label: "Not published",
      variant: "attention",
      description: "The iPads here can't be used until this site is published.",
    };
  }
  const when = formatMoment(site.publishedAt, site.timezone);
  const by = site.publishedBy === null ? "" : ` by ${site.publishedBy}`;
  return site.hasUnpublishedChanges
    ? {
        label: "Unpublished changes",
        variant: "attention",
        description: `Published ${when}${by}. The iPads show that until you publish again.`,
      }
    : {
        label: "Published",
        variant: "success",
        description: `Published ${when}${by}. The iPads show what's here.`,
      };
}

// What the middle of the home screen shows, in the order the kiosk draws
// it, top to bottom.
export const HOME_LAYOUTS: readonly MenuOption<HomeLayout>[] = [
  { value: "LOGO_TEXT", label: "Logo, then welcome" },
  { value: "TEXT_LOGO", label: "Welcome, then logo" },
  { value: "TEXT", label: "Welcome only" },
  { value: "LOGO", label: "Logo only" },
  { value: "EMPTY", label: "Neither" },
];

export function layoutParts(layout: HomeLayout): ("logo" | "welcome")[] {
  switch (layout) {
    case "LOGO_TEXT":
      return ["logo", "welcome"];
    case "TEXT_LOGO":
      return ["welcome", "logo"];
    case "TEXT":
      return ["welcome"];
    case "LOGO":
      return ["logo"];
    case "EMPTY":
      return [];
  }
}

// How long the kiosk waits with no one in view before going back to the
// home screen.
export const IDLE_CHOICES: readonly MenuOption<"30" | "60" | "120">[] = [
  { value: "30", label: "30 seconds" },
  { value: "60", label: "1 minute" },
  { value: "120", label: "2 minutes" },
];

// Where a question comes in the visitor's steps: the questions asked, in
// order. Null for one that isn't asked.
export function questionStep(
  fields: readonly Pick<ButtonFieldInput, "isActive">[],
  index: number,
): { step: number; steps: number } | null {
  if (fields[index]?.isActive !== true) return null;
  const asked = fields.filter((field) => field.isActive);
  return {
    step: fields.slice(0, index).filter((field) => field.isActive).length + 1,
    steps: asked.length,
  };
}

// The hint in the search for who they're here to see, by who can be
// picked.
export function hostSearchHint(scope: HostScope | null): string {
  switch (scope) {
    case "DEPARTMENTS":
      return "Type a department";
    case "BOTH":
      return "Type a name or a department";
    default:
      return "Type a name";
  }
}
