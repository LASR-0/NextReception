import { useEffect } from "react";
import { useSearchParams } from "react-router";

// A page for one site keeps it in its address (?site=3), so a link to the
// page opens the same site; the frame reads it back (site-choice.ts).
export function useSiteInAddress(siteId: number) {
  const [search, setSearch] = useSearchParams();
  const named = search.get("site");
  useEffect(() => {
    if (named !== String(siteId)) {
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("site", String(siteId));
          return next;
        },
        { replace: true },
      );
    }
  }, [named, siteId, setSearch]);
}
