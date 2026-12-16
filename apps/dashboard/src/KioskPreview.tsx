import type {
  ButtonFieldInput,
  FieldType,
  HostScope,
  IconPreset,
  KioskSite,
} from "@nextreception/contract";
import {
  CalendarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PackageIcon,
  SearchIcon,
} from "@primer/octicons-react";
import type { ReactNode } from "react";
import { ICONS } from "./icons.js";
import { KeyboardPicture } from "./KioskKeyboard.js";
import { NAME_SEARCH, keyboardForField } from "./kiosk-keyboard.js";
import { hostSearchHint, layoutParts } from "./kiosk-view.js";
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
            <HomeMiddle site={site} />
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
            <HomeMiddle site={site} />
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
export function HomeMiddle({ site }: { site: KioskSite }) {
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

// A question's screen, one question to a screen as the kiosk asks them
// (brief 5, F2; Luke, 15 Dec): Back, the step, the question and how it's
// answered, from the question as it's being edited. Typed answers leave
// the bottom half for the iPad's keyboard, drawn as the answer opens it.
export interface QuestionScreen {
  field: Pick<ButtonFieldInput, "type" | "title" | "placeholder" | "options">;
  // Where it comes in the questions asked; null when it isn't asked.
  step: { step: number; steps: number } | null;
  // Who a question of who they're here to see can pick.
  hostScope: HostScope | null;
  // The couriers a delivery button offers: the active ones with a name,
  // and where each one's logo is, if it has one.
  couriers: readonly PreviewCourier[];
}

export interface PreviewCourier {
  name: string;
  logoUrl: string | null;
}

const TYPED_ANSWERS: ReadonlySet<FieldType> = new Set([
  "FULL_NAME",
  "COMPANY",
  "EMAIL",
  "PHONE",
  "TEXT",
  "NUMBER",
  "HOST",
]);

export function KioskQuestionPreview({
  site,
  screen,
  number,
}: {
  site: KioskSite;
  screen: QuestionScreen;
  // The question's number in the editor's list.
  number: number;
}) {
  const mode = site.themeMode === "DARK" ? "dark" : "light";
  const { field } = screen;
  const typed = TYPED_ANSWERS.has(field.type);
  return (
    <div
      className={styles.ipad}
      data-color-mode={mode}
      data-light-theme="light"
      data-dark-theme="dark"
      role="img"
      aria-label={`The screen for question ${String(number)}, in the ${mode} theme`}
    >
      <div className={styles.question}>
        <div className={typed ? styles.questionTop : styles.questionWhole}>
          <div className={styles.top}>
            <span className={styles.back}>
              <ChevronLeftIcon className={styles.backIcon} />
              Back
            </span>
            {screen.step !== null && <Steps {...screen.step} />}
          </div>
          <p className={styles.questionTitle}>
            {field.title === "" ? (
              <span className={styles.unwritten}>The question shows here.</span>
            ) : (
              field.title
            )}
          </p>
          <Answer screen={screen} />
        </div>
        {typed && (
          // Who they're here to see is a search for a name.
          <KeyboardPicture
            keyboard={keyboardForField(field.type) ?? NAME_SEARCH}
          />
        )}
      </div>
    </div>
  );
}

// "Step 2 of 4", and a bar for each step.
export function Steps({ step, steps }: { step: number; steps: number }) {
  return (
    <span className={styles.steps}>
      Step {step} of {steps}
      <span className={styles.stepBars}>
        {Array.from({ length: steps }, (_, index) => (
          <span
            key={index}
            className={index < step ? styles.stepDone : styles.stepToCome}
          />
        ))}
      </span>
    </span>
  );
}

// How the question is answered.
function Answer({ screen }: { screen: QuestionScreen }) {
  const { field } = screen;
  switch (field.type) {
    case "HOST":
      return (
        <div className={styles.answerBox}>
          <SearchIcon className={styles.answerIcon} />
          <span className={styles.hint}>
            {hostSearchHint(screen.hostScope)}
          </span>
        </div>
      );
    case "YES_NO":
      return (
        <div className={styles.choices}>
          <span className={styles.choice}>Yes</span>
          <span className={styles.choice}>No</span>
        </div>
      );
    case "CHOICE":
      return (field.options ?? []).length === 0 ? (
        <span className={styles.unwritten}>The answers show here.</span>
      ) : (
        <div className={styles.choices}>
          {(field.options ?? []).map((option, index) => (
            <span key={index} className={styles.choice}>
              {option}
            </span>
          ))}
        </div>
      );
    case "COURIER":
      // Only the couriers set up: "Someone else" is one an admin adds, not
      // one the kiosk always shows (brief 3, D66).
      return screen.couriers.length === 0 ? (
        <span className={styles.unwritten}>The couriers show here.</span>
      ) : (
        <div className={styles.couriers}>
          {screen.couriers.map((courier, index) => (
            <span key={index} className={styles.choice}>
              <CourierTile courier={courier} />
            </span>
          ))}
        </div>
      );
    case "PHOTO":
      return (
        <div className={styles.photo}>
          <div className={styles.photoCamera}>
            <div className={styles.face} />
          </div>
          <div className={styles.photoSide}>
            <span className={styles.hint}>
              Line your face up with the oval.
            </span>
            <span className={styles.next}>Take photo</span>
          </div>
        </div>
      );
    case "DATE":
      return (
        <div className={styles.typed}>
          <div className={styles.answerBox}>
            <CalendarIcon className={styles.answerIcon} />
            <span className={styles.hint}>
              {field.placeholder ?? "Pick a date"}
            </span>
          </div>
          <NextButton />
        </div>
      );
    default:
      return (
        <div className={styles.typed}>
          <div className={styles.answerBox}>
            <span className={styles.hint}>{field.placeholder ?? ""}</span>
          </div>
          <NextButton />
        </div>
      );
  }
}

function NextButton() {
  return (
    <span className={styles.next}>
      Next
      <ChevronRightIcon className={styles.backIcon} />
    </span>
  );
}

// A courier's tile: its logo, if it has one, over its name. The logo is
// decoration: the name says which courier it is.
export function CourierTile({ courier }: { courier: PreviewCourier }) {
  return courier.logoUrl === null ? (
    courier.name
  ) : (
    <span className={styles.courierWithLogo}>
      <img className={styles.courierLogo} src={courier.logoUrl} alt="" />
      {courier.name}
    </span>
  );
}

// Where a driver goes before anyone is told: the courier, the directions
// and the photo, either of which can be left out.
export function DirectionsBody({
  courier,
  directions,
  photoUrl,
}: {
  courier: string;
  directions: ReactNode;
  photoUrl: string | null;
}) {
  return (
    <div className={styles.directionsWith}>
      <div className={styles.directions}>
        <PackageIcon className={styles.directionsIcon} />
        <div className={styles.directionsText}>
          <p className={styles.directionsCourier}>{courier}</p>
          {directions !== null && directions !== undefined && (
            <p className={styles.directionsBody}>{directions}</p>
          )}
        </div>
      </div>
      {photoUrl !== null && (
        <img
          className={styles.directionsPhoto}
          src={photoUrl}
          alt="A photo of where to go"
        />
      )}
    </div>
  );
}

// The directions screen, as the editor shows it: for a courier whose
// deliveries go to the people told, after its questions.
export function KioskDirectionsPreview({
  site,
  courier,
  directions,
  photoUrl,
}: {
  site: KioskSite;
  courier: string;
  directions: string | null;
  photoUrl: string | null;
}) {
  const mode = site.themeMode === "DARK" ? "dark" : "light";
  return (
    <div
      className={styles.ipad}
      data-color-mode={mode}
      data-light-theme="light"
      data-dark-theme="dark"
      role="img"
      aria-label={`The directions screen, in the ${mode} theme`}
    >
      <div className={styles.question}>
        <div className={styles.questionWhole}>
          <div className={styles.top}>
            <span className={styles.back}>
              <ChevronLeftIcon className={styles.backIcon} />
              Back
            </span>
          </div>
          <p className={styles.questionTitle}>Where to go</p>
          <DirectionsBody
            courier={courier}
            directions={
              directions ??
              (photoUrl === null ? (
                <span className={styles.unwritten}>
                  The directions show here.
                </span>
              ) : null)
            }
            photoUrl={photoUrl}
          />
          <span className={styles.directionsNext}>
            <span className={styles.next}>
              Next
              <ChevronRightIcon className={styles.backIcon} />
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
