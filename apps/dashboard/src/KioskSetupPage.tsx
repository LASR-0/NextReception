import type { Site, SiteChoice } from "@nextreception/contract";
import { Button, Label, PageHeader, Text, UnderlineNav } from "@primer/react";
import { useCallback, useEffect, useState } from "react";
import {
  Outlet,
  Link as RouterLink,
  useLocation,
  useOutletContext,
} from "react-router";
import {
  type ApiResult,
  type SendResult,
  discardSiteChanges,
  fetchSite,
  publishSite,
} from "./api.js";
import { Confirm } from "./Confirm.js";
import { type FrameContext, useFrame } from "./frame-context.js";
import { publishStatus } from "./kiosk-view.js";
import { useSiteInAddress } from "./site-address.js";
import { Empty, Loading, ProblemWith } from "./states.js";
import { formatMoment } from "./times.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup (brief 5, F), for admins (D112): what visitors see on a
// site's iPads. Changes save to the site's setup straight away, and the
// iPads show them once they're published (D59); Discard puts the setup
// back as it was published. This is the frame: the publish state, Publish
// and Discard, and a tab for each part (/kiosk is the home screen).

// What a part of Kiosk setup gets: the frame's context, as useFrame()
// there reads this one, with the site's whole setup.
export interface KioskOutlet extends FrameContext {
  site: Site;
  // A change saved: the site as the API answered.
  siteChanged: (site: Site) => void;
  // A change saved that the API answered without the site (a button's):
  // fetch it again, for whether there's anything to publish.
  refreshSite: () => void;
  // A change being saved, so Publish waits for it.
  saving: (busy: boolean) => void;
  // Bumped when the setup changed under the page (Discard): start again
  // from the site as it is.
  version: number;
}

export const useKioskSetup = () => useOutletContext<KioskOutlet>();

const TABS = [
  { to: "/kiosk", label: "Home screen" },
  { to: "/kiosk/buttons", label: "Buttons" },
  { to: "/kiosk/departments", label: "Departments" },
  { to: "/kiosk/settings", label: "Site settings" },
  // The kiosk to use as a visitor would (Luke, 15 Dec).
  { to: "/kiosk/try", label: "Try it" },
] as const;

export function KioskSetupPage() {
  const frame = useFrame();
  const { site } = frame;
  if (site === null) {
    return (
      <Empty
        title="No sites yet"
        description="A site's kiosk is set up here once an admin has made the site, from its location in HRT."
      />
    );
  }
  return <SiteKioskSetup key={site.id} frame={frame} choice={site} />;
}

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

function SiteKioskSetup({
  frame,
  choice,
}: {
  frame: FrameContext;
  choice: SiteChoice;
}) {
  useSiteInAddress(choice.id);
  const { pathname, search } = useLocation();
  const [loaded, setLoaded] = useState<ApiResult<Site> | null>(null);
  // Bumped to fetch the site again.
  const [siteVersion, setSiteVersion] = useState(0);
  const [version, setVersion] = useState(0);
  const [savingCount, setSavingCount] = useState(0);
  const [confirming, setConfirming] = useState<"publish" | "discard" | null>(
    null,
  );
  const [failed, setFailed] = useState<Failed | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchSite(choice.id, controller.signal).then(
      (result) => {
        // Once there's a site, keep showing it if fetching again fails.
        setLoaded((current) =>
          result.state !== "ok" && current?.state === "ok" ? current : result,
        );
      },
      () => {
        // Aborted: the page closed, or it's being fetched again.
      },
    );
    return () => {
      controller.abort();
    };
  }, [choice.id, siteVersion]);

  const siteChanged = useCallback((site: Site) => {
    setLoaded({ state: "ok", data: site });
  }, []);
  const refreshSite = useCallback(() => {
    setSiteVersion((v) => v + 1);
  }, []);
  const saving = useCallback((busy: boolean) => {
    setSavingCount((count) => count + (busy ? 1 : -1));
  }, []);

  if (loaded === null) return <Loading what="the kiosk setup" />;
  if (loaded.state !== "ok") return <ProblemWith result={loaded} />;
  const site = loaded.data;
  const status = publishStatus(site);
  const busy = savingCount > 0;

  async function run(
    change: () => Promise<SendResult<Site>>,
    startAgain: boolean,
  ) {
    setFailed(null);
    const result = await change();
    setConfirming(null);
    if (result.state === "ok") {
      siteChanged(result.data);
      // The header's sites give each one's name as saved and its zone as
      // published: Publish can change the zone, and Discard both.
      frame.sitesChanged();
      if (startAgain) setVersion((v) => v + 1);
    } else {
      setFailed(result);
    }
  }

  const outlet: KioskOutlet = {
    ...frame,
    site,
    siteChanged,
    refreshSite,
    saving,
    version,
  };

  return (
    <div className={styles.page}>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">Kiosk setup</PageHeader.Title>
        </PageHeader.TitleArea>
        <PageHeader.Description>
          <Text className={styles.muted}>
            What visitors see on the iPads at {site.displayName}. Saved changes
            go to the iPads when you publish.
          </Text>
        </PageHeader.Description>
        <PageHeader.Actions>
          <Button
            disabled={
              busy || site.publishedAt === null || !site.hasUnpublishedChanges
            }
            onClick={() => {
              setConfirming("discard");
            }}
          >
            Discard changes
          </Button>
          <Button
            variant="primary"
            disabled={busy || !site.hasUnpublishedChanges}
            onClick={() => {
              setConfirming("publish");
            }}
          >
            Publish to kiosk
          </Button>
        </PageHeader.Actions>
      </PageHeader>

      <p className={styles.status}>
        <Label variant={status.variant}>{status.label}</Label>
        <Text className={styles.muted}>{status.description}</Text>
      </p>
      {failed !== null && <ProblemWith result={failed} />}

      <UnderlineNav aria-label="Kiosk setup">
        {TABS.map((tab) => (
          <UnderlineNav.Item
            key={tab.to}
            as={RouterLink}
            to={`${tab.to}${search}`}
            aria-current={
              pathname === tab.to ||
              (tab.to !== "/kiosk" && pathname.startsWith(`${tab.to}/`))
                ? "page"
                : undefined
            }
          >
            {tab.label}
          </UnderlineNav.Item>
        ))}
      </UnderlineNav>

      <Outlet context={outlet} />

      {confirming === "publish" && (
        <Confirm
          title={`Publish to the iPads at ${site.displayName}?`}
          action="Publish"
          onClose={() => {
            setConfirming(null);
          }}
          onConfirm={async () => {
            await run(() => publishSite(site.id), false);
            // What's published is what the warnings go by.
            frame.warningsChanged();
          }}
        >
          Everything set up for this site goes to its iPads at their next
          check-in, within about a minute: the home screen, the buttons and
          their questions, and the site's settings.
        </Confirm>
      )}
      {confirming === "discard" && site.publishedAt !== null && (
        <Confirm
          title="Discard the unpublished changes?"
          action="Discard changes"
          danger
          onClose={() => {
            setConfirming(null);
          }}
          onConfirm={() => run(() => discardSiteChanges(site.id), true)}
        >
          The home screen, buttons and site settings go back to what was
          published {formatMoment(site.publishedAt, site.timezone)}. Every
          change since is lost.
        </Confirm>
      )}
    </div>
  );
}
