import type { IconPreset, KioskSite } from "@nextreception/contract";
import { ChevronLeftIcon } from "@primer/octicons-react";
import { ICONS } from "./icons.js";
import { layoutParts } from "./kiosk-view.js";
import { dayIn, formatShortDate, formatTime } from "./times.js";
import styles from "./KioskPreview.module.css";

// The kiosk's home screen as the dashboard can draw it (brief 5, F1): a web
// approximation of the iPad app (brief 6), from the same configuration, in
// the site's theme with the organisation's colours. A full-size iPad in
// landscape, 1194 by 834 points, scaled to fit.

export type HomeState = "waiting" | "walks-up";

export function KioskHomePreview({
  site,
  state,
  now,
}: {
  site: KioskSite;
  state: HomeState;
  now: Date;
}) {
  const mode = site.themeMode === "DARK" ? "dark" : "light";
  const camera = state === "walks-up" && site.wakeEnabled;
  return (
    <div
      className={styles.ipad}
      data-color-mode={mode}
      data-light-theme="light"
      data-dark-theme="dark"
      role="img"
      aria-label={`The home screen${camera ? " as someone walks up" : ""}, in the ${mode} theme`}
    >
      {camera ? (
        <div className={styles.wake}>
          <div className={styles.camera}>
            <div className={styles.face} />
            <p className={styles.cameraNote}>
              The camera only wakes the screen. Nothing is saved until you take
              your photo.
            </p>
          </div>
          <div className={styles.side}>
            <p className={styles.site}>{site.displayName}</p>
            <Middle site={site} />
            <div className={styles.signIn}>{site.startButtonLabel}</div>
            {site.showSignOutButton && (
              <div className={styles.signOut}>Leaving? Sign out</div>
            )}
          </div>
        </div>
      ) : (
        <div className={styles.home}>
          <div className={styles.top}>
            <p className={styles.site}>{site.displayName}</p>
            <p className={styles.site}>
              {formatShortDate(dayIn(site.timezone, now))} ·{" "}
              {formatTime(now, site.timezone)}
            </p>
          </div>
          <div className={styles.middle}>
            <Middle site={site} />
            <div className={styles.signIn}>{site.startButtonLabel}</div>
          </div>
          <div className={styles.bottom}>
            <p className={styles.notice}>{site.collectionNotice}</p>
            {site.showSignOutButton && (
              <div className={styles.signOut}>Leaving? Sign out</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// The logo and the welcome, as the layout has them.
function Middle({ site }: { site: KioskSite }) {
  return (
    <>
      {layoutParts(site.layout).map((part) =>
        part === "logo" ? (
          site.logoUrl === null ? null : (
            <img key="logo" className={styles.logo} src={site.logoUrl} alt="" />
          )
        ) : (
          <p key="welcome" className={styles.welcome}>
            {site.welcomeText}
          </p>
        ),
      )}
    </>
  );
}

// A button's tile: a kiosk configuration's button, or one being edited.
export interface PreviewTile {
  id: number | "new";
  label: string;
  description: string | null;
  iconPreset?: IconPreset | null;
}

// The button screen: the site's message over its buttons, three across, as
// visitors see it after tapping to sign in; the one being edited marked.
export function KioskButtonsPreview({
  site,
  buttons,
  selected,
}: {
  site: KioskSite;
  buttons: readonly PreviewTile[];
  selected?: PreviewTile["id"];
}) {
  const mode = site.themeMode === "DARK" ? "dark" : "light";
  return (
    <div
      className={styles.ipad}
      data-color-mode={mode}
      data-light-theme="light"
      data-dark-theme="dark"
      role="img"
      aria-label={`The button screen, in the ${mode} theme`}
    >
      <div className={styles.buttons}>
        <div className={styles.top}>
          <span className={styles.back}>
            <ChevronLeftIcon className={styles.backIcon} />
            Back
          </span>
          {site.logoUrl !== null && (
            <img className={styles.smallLogo} src={site.logoUrl} alt="" />
          )}
        </div>
        <p className={styles.message}>{site.buttonScreenText}</p>
        <ul className={styles.tiles}>
          {buttons.map((button) => {
            const Icon =
              button.iconPreset === undefined || button.iconPreset === null
                ? null
                : ICONS[button.iconPreset];
            return (
              <li
                key={button.id}
                className={
                  button.id === selected ? styles.selectedTile : styles.tile
                }
                aria-current={button.id === selected ? "true" : undefined}
              >
                {Icon !== null && <Icon className={styles.tileIcon} />}
                <span className={styles.tileLabel}>{button.label}</span>
                {button.description !== null && button.description !== "" && (
                  <span className={styles.tileDescription}>
                    {button.description}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
