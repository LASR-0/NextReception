import type { Me, SiteChoice } from "@nextreception/contract";
import { useOutletContext } from "react-router";

// What the frame (Frame.tsx) hands every page. A page only renders once
// the frame knows who is signed in: until then, or when they're signed out
// or the API can't be reached, the frame shows that instead.
export interface FrameContext {
  me: Me;
  // The site chosen in the header's site picker; null when there are no
  // sites yet.
  site: SiteChoice | null;
  // A site's name or time zone changed (Site settings, Discard): fetch
  // who is signed in again, for the header's sites.
  sitesChanged: () => void;
}

export const useFrame = () => useOutletContext<FrameContext>();
