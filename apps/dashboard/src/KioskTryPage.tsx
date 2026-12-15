import type { KioskConfig, SitePeople } from "@nextreception/contract";
import { ScreenFullIcon, SyncIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useEffect, useRef, useState } from "react";
import { type ApiResult, fetchKioskPreview, fetchSitePeople } from "./api.js";
import { useKioskSetup } from "./KioskSetupPage.js";
import { KioskTry } from "./KioskTry.js";
import { Panel } from "./Panel.js";
import { Loading, ProblemWith } from "./states.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup's Try it tab (Luke, 15 Dec): the site's kiosk to use as a
// visitor would, from the setup as it is now, unpublished changes and all,
// before it goes to the iPads. It runs in the browser and sends nothing.
export function KioskTryPage() {
  const { site, version } = useKioskSetup();
  const [config, setConfig] = useState<ApiResult<KioskConfig> | null>(null);
  const [people, setPeople] = useState<ApiResult<SitePeople> | null>(null);
  // Bumped by Start again: the setup fetched again and the kiosk fresh.
  const [round, setRound] = useState(0);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const aborted = () => {
      // The page closed, or it's being fetched again.
    };
    fetchKioskPreview(site.id, controller.signal).then(setConfig, aborted);
    fetchSitePeople(site.id, controller.signal).then(setPeople, aborted);
    return () => {
      controller.abort();
    };
  }, [site.id, version, round]);

  const canFillScreen =
    typeof document !== "undefined" && document.fullscreenEnabled;

  return (
    <Panel
      title="Try the kiosk"
      description="Use it as a visitor would, with the setup as it is now, unpublished changes included. Nothing is sent: no one is signed in or told."
      action={
        <div className={styles.actions}>
          <Button
            leadingVisual={SyncIcon}
            onClick={() => {
              setRound((r) => r + 1);
            }}
          >
            Start again
          </Button>
          {canFillScreen && (
            <Button
              leadingVisual={ScreenFullIcon}
              onClick={() => {
                void stage.current?.requestFullscreen();
              }}
            >
              Full screen
            </Button>
          )}
        </div>
      }
    >
      {config === null ? (
        <Loading what="the kiosk" />
      ) : config.state !== "ok" ? (
        <ProblemWith result={config} />
      ) : (
        <div ref={stage} className={styles.stage}>
          <KioskTry
            key={round}
            config={config.data}
            people={people?.state === "ok" ? people.data.people : []}
          />
        </div>
      )}
      <ul className={styles.tryNotes}>
        <li>
          Click to tap and drag to scroll, as with a finger on the iPad. Type on
          your own keyboard.
        </li>
        <li>
          &ldquo;Who are you here to see?&rdquo; finds this site&rsquo;s people
          and departments. On the iPad it also finds people based at other
          sites.
        </li>
        <li>
          The camera isn&rsquo;t used, and no one is recognised as a returning
          visitor.
        </li>
        <li>
          Visitors you sign in here can sign out here, until you start again.
        </li>
      </ul>
    </Panel>
  );
}
