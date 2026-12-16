import type {
  KioskButton,
  KioskConfig,
  KioskCourier,
  KioskField,
  KioskSite,
} from "@nextreception/contract";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PeopleIcon,
  SearchIcon,
} from "@primer/octicons-react";
import {
  type SyntheticEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { HOST_SEARCH, type HostScope } from "@nextreception/contract";
import { searchKioskHosts } from "./api.js";
import { ICONS } from "./icons.js";
import {
  KioskKeyboard,
  type OpenKeyboard,
  opensKeyboard,
} from "./KioskKeyboard.js";
import { NAME_SEARCH, keyboardForField } from "./kiosk-keyboard.js";
import {
  CourierTile,
  DirectionsBody,
  HomeMiddle,
  Steps,
} from "./KioskPreview.js";
import {
  type AskingButton,
  type HostPick,
  type TryAnswer,
  type TryAnswers,
  askedFields,
  checkTyped,
  dispatchCourier,
  initials,
  pickDetail,
  visitOf,
} from "./kiosk-try.js";
import { hostSearchHint } from "./kiosk-view.js";
import { dayIn, formatShortDate, formatTime } from "./times.js";
import { useTouchScroll } from "./touch-scroll.js";
import preview from "./KioskPreview.module.css";
import styles from "./KioskTry.module.css";

// The kiosk to try (Luke, 15 Dec): the iPad as a visitor uses it, from a
// site's setup as it is now. Tap to sign in, pick a button, answer its
// questions one to a screen, see Thanks, and sign out again. It draws as
// the previews do, at the iPad's size scaled to fit, and the mouse works
// as a finger. Nothing leaves the browser: visits made here live only
// until the kiosk is tried again.

type DeliveryButton = Extract<KioskButton, { type: "DELIVERY" }>;

type Screen =
  | { kind: "home" }
  | { kind: "buttons" }
  | { kind: "question"; button: AskingButton; index: number }
  | { kind: "directions"; button: DeliveryButton; courier: KioskCourier }
  | {
      kind: "thanks";
      button: AskingButton;
      hostName: string | null;
    }
  | { kind: "signOut" }
  | { kind: "goodbye"; shortName: string };

// A visit made while trying the kiosk, for its sign-out screen.
interface TryVisit {
  id: number;
  shortName: string;
  hostName: string | null;
  buttonLabel: string;
  at: Date;
}

// Class names together, leaving out any not set.
const classes = (...names: (string | false | undefined)[]) =>
  names.filter(Boolean).join(" ");

// How long Thanks and goodbye stay before the home screen, as the kiosk.
const THANKS_SECONDS = 10;

export function KioskTry({
  siteId,
  config,
}: {
  siteId: number;
  config: KioskConfig;
}) {
  const { site } = config;
  const mode = site.themeMode === "DARK" ? "dark" : "light";
  const [screen, setScreen] = useState<Screen>({ kind: "home" });
  const [answers, setAnswers] = useState<TryAnswers>({});
  const [visits, setVisits] = useState<TryVisit[]>([]);
  const device = useRef<HTMLDivElement>(null);
  // When the screen was last touched, for going back home when idle.
  const touched = useRef(0);
  useTouchScroll(device);

  const goHome = () => {
    setAnswers({});
    setScreen({ kind: "home" });
  };

  // Back to the home screen after the site's idle time with no one using
  // it (on the iPad: no face in view).
  useEffect(() => {
    if (screen.kind === "home") return;
    touched.current = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - touched.current >= site.idleTimeoutSeconds * 1000) {
        setAnswers({});
        setScreen({ kind: "home" });
      }
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [screen.kind, site.idleTimeoutSeconds]);

  function choose(button: KioskButton) {
    if (button.type === "SIGN_OUT") {
      setScreen({ kind: "signOut" });
      return;
    }
    setAnswers({});
    if (askedFields(button, {}).length === 0) finish(button, {});
    else setScreen({ kind: "question", button, index: 0 });
  }

  // An answer given (null: left unanswered), then the next question, or
  // the end.
  function answer(
    button: AskingButton,
    field: KioskField,
    given: TryAnswer | null,
  ) {
    const withThis = new Map(
      Object.entries(answers).map(([id, a]) => [Number(id), a] as const),
    );
    if (given === null) withThis.delete(field.id);
    else withThis.set(field.id, given);
    const asked = askedFields(button, Object.fromEntries(withThis));
    // A question no longer asked (who a delivery is for, once the courier
    // goes to dispatch) keeps no answer.
    const next: TryAnswers = Object.fromEntries(
      [...withThis].filter(([id]) => asked.some((f) => f.id === id)),
    );
    setAnswers(next);
    const at = asked.findIndex((f) => f.id === field.id);
    if (at + 1 < asked.length) {
      setScreen({ kind: "question", button, index: at + 1 });
    } else {
      finish(button, next);
    }
  }

  function finish(button: AskingButton, given: TryAnswers) {
    const courier = dispatchCourier(button, given);
    if (
      button.type === "DELIVERY" &&
      courier !== null &&
      (button.deliveryDirections !== null || button.directionsPhotoUrl !== null)
    ) {
      setScreen({ kind: "directions", button, courier });
    } else {
      thank(button, given);
    }
  }

  function thank(button: AskingButton, given: TryAnswers) {
    const visit = visitOf(button, given);
    // A delivery is signed out as it's made, so it isn't on the sign-out
    // screen.
    if (button.type !== "DELIVERY") {
      setVisits((current) => [
        ...current,
        {
          id: current.length + 1,
          ...visit,
          buttonLabel: button.label,
          at: new Date(),
        },
      ]);
    }
    setScreen({ kind: "thanks", button, hostName: visit.hostName });
  }

  return (
    <div className={styles.bezel}>
      <div
        ref={device}
        className={classes(preview.ipad, styles.device)}
        data-color-mode={mode}
        data-light-theme="light"
        data-dark-theme="dark"
        role="region"
        aria-label="The kiosk, to try"
        onPointerDown={() => {
          touched.current = Date.now();
        }}
        onMouseDown={(event) => {
          // A tap on a button leaves the box being typed in focused, and
          // so the keyboard up, as the iPad does.
          const typing = document.activeElement;
          if (
            typing instanceof HTMLInputElement &&
            event.currentTarget.contains(typing) &&
            event.target instanceof Element &&
            event.target.closest("button") !== null
          ) {
            event.preventDefault();
          }
        }}
        onKeyDown={() => {
          touched.current = Date.now();
        }}
      >
        {screen.kind === "home" && (
          <HomeScreen
            site={site}
            onSignIn={() => {
              setScreen({ kind: "buttons" });
            }}
            onSignOut={() => {
              setScreen({ kind: "signOut" });
            }}
          />
        )}
        {screen.kind === "buttons" && (
          <ButtonsScreen
            site={site}
            buttons={config.buttons}
            onBack={goHome}
            onChoose={choose}
          />
        )}
        {screen.kind === "question" &&
          (() => {
            const { button, index } = screen;
            const asked = askedFields(button, answers);
            const field = asked[index];
            if (field === undefined) return null;
            return (
              <QuestionScreen
                key={field.id}
                button={button}
                field={field}
                step={{ step: index + 1, steps: asked.length }}
                given={answers[field.id]}
                siteId={siteId}
                onBack={() => {
                  setScreen(
                    index === 0
                      ? { kind: "buttons" }
                      : { kind: "question", button, index: index - 1 },
                  );
                }}
                onAnswer={(given) => {
                  answer(button, field, given);
                }}
              />
            );
          })()}
        {screen.kind === "directions" && (
          <DirectionsScreen
            courier={screen.courier}
            directions={screen.button.deliveryDirections}
            photoUrl={screen.button.directionsPhotoUrl}
            onBack={() => {
              const asked = askedFields(screen.button, answers);
              setScreen({
                kind: "question",
                button: screen.button,
                index: asked.length - 1,
              });
            }}
            onNext={() => {
              thank(screen.button, answers);
            }}
          />
        )}
        {screen.kind === "thanks" && (
          <ThanksScreen
            button={screen.button}
            hostName={screen.hostName}
            onDone={goHome}
          />
        )}
        {screen.kind === "signOut" && (
          <SignOutScreen
            site={site}
            visits={visits}
            onBack={goHome}
            onSignOut={(visit) => {
              setVisits((current) => current.filter((v) => v.id !== visit.id));
              setScreen({ kind: "goodbye", shortName: visit.shortName });
            }}
          />
        )}
        {screen.kind === "goodbye" && (
          <GoodbyeScreen shortName={screen.shortName} onDone={goHome} />
        )}
      </div>
    </div>
  );
}

// The home screen, as its preview, with the time kept current.
function HomeScreen({
  site,
  onSignIn,
  onSignOut,
}: {
  site: KioskSite;
  onSignIn: () => void;
  onSignOut: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <div className={preview.home}>
      <div className={preview.top}>
        <p className={preview.site}>{site.displayName}</p>
        <p className={preview.site}>
          {formatShortDate(dayIn(site.timezone, now))} ·{" "}
          {formatTime(now, site.timezone)}
        </p>
      </div>
      <div className={preview.middle}>
        <HomeMiddle site={site} />
        <button type="button" className={preview.signIn} onClick={onSignIn}>
          {site.startButtonLabel}
        </button>
      </div>
      <div className={preview.bottom}>
        <p className={classes(preview.notice, styles.notice)}>
          {site.collectionNotice}
        </p>
        {site.showSignOutButton && (
          <button type="button" className={preview.signOut} onClick={onSignOut}>
            Leaving? Sign out
          </button>
        )}
      </div>
    </div>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className={preview.back} onClick={onBack}>
      <ChevronLeftIcon className={preview.backIcon} />
      Back
    </button>
  );
}

function ButtonsScreen({
  site,
  buttons,
  onBack,
  onChoose,
}: {
  site: KioskSite;
  buttons: readonly KioskButton[];
  onBack: () => void;
  onChoose: (button: KioskButton) => void;
}) {
  return (
    <div className={preview.buttons}>
      <div className={preview.top}>
        <BackButton onBack={onBack} />
        {site.logoUrl !== null && (
          <img className={preview.smallLogo} src={site.logoUrl} alt="" />
        )}
      </div>
      <p className={preview.message}>{site.buttonScreenText}</p>
      <div className={styles.scroll}>
        {buttons.length === 0 ? (
          <p className={styles.muted}>
            No buttons are on the kiosk. Add one in Buttons.
          </p>
        ) : (
          <ul className={preview.tiles}>
            {buttons.map((button) => {
              const Icon =
                button.iconPreset === undefined
                  ? null
                  : ICONS[button.iconPreset];
              return (
                <li key={button.id} className={styles.tileItem}>
                  <button
                    type="button"
                    className={classes(preview.tile, styles.tap)}
                    onClick={() => {
                      onChoose(button);
                    }}
                  >
                    {Icon !== null && <Icon className={preview.tileIcon} />}
                    <span className={preview.tileLabel}>{button.label}</span>
                    {button.description !== null &&
                      button.description !== "" && (
                        <span className={preview.tileDescription}>
                          {button.description}
                        </span>
                      )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

// One question, as the kiosk asks it, across the whole screen; while a
// typed answer is being typed, over the keyboard.
function QuestionScreen({
  button,
  field,
  step,
  given,
  siteId,
  onBack,
  onAnswer,
}: {
  button: AskingButton;
  field: KioskField;
  step: { step: number; steps: number };
  given: TryAnswer | undefined;
  siteId: number;
  onBack: () => void;
  onAnswer: (answer: TryAnswer | null) => void;
}) {
  const [keyboard, setKeyboard] = useState<OpenKeyboard | null>(null);
  const skip = field.required ? null : (
    <button
      type="button"
      className={styles.skip}
      onClick={() => {
        onAnswer(null);
      }}
    >
      Skip
    </button>
  );
  let body: ReactNode;
  switch (field.type) {
    case "HOST":
      body = (
        <HostSearch
          field={field}
          siteId={siteId}
          buttonId={button.id}
          scope={button.type === "NOTIFY" ? undefined : button.hostScope}
          given={given}
          onPick={(pick) => {
            onAnswer({ kind: "host", pick });
          }}
          onKeyboard={setKeyboard}
        />
      );
      break;
    case "YES_NO":
      body = (
        <Picks
          options={["Yes", "No"]}
          picked={
            given?.kind === "yesNo" ? (given.value ? "Yes" : "No") : undefined
          }
          onPick={(option) => {
            onAnswer({ kind: "yesNo", value: option === "Yes" });
          }}
          skip={skip}
        />
      );
      break;
    case "CHOICE":
      body = (
        <Picks
          options={field.options}
          picked={given?.kind === "choice" ? given.value : undefined}
          onPick={(value) => {
            onAnswer({ kind: "choice", value });
          }}
          skip={skip}
        />
      );
      break;
    case "COURIER": {
      const couriers = button.type === "DELIVERY" ? button.couriers : [];
      body = (
        <Picks
          options={couriers.map((courier) => courier.name)}
          logos={couriers.map((courier) => courier.logoUrl)}
          picked={given?.kind === "courier" ? given.courier.name : undefined}
          onPick={(name) => {
            const courier = couriers.find((c) => c.name === name);
            if (courier !== undefined) onAnswer({ kind: "courier", courier });
          }}
          skip={skip}
          wide
        />
      );
      break;
    }
    case "PHOTO":
      body = (
        <Photo
          taken={given?.kind === "photo"}
          onUse={() => {
            onAnswer({ kind: "photo" });
          }}
          skip={skip}
        />
      );
      break;
    default:
      body = (
        <Typed
          field={field}
          given={given?.kind === "typed" ? given.value : ""}
          onAnswer={(value) => {
            onAnswer(value === null ? null : { kind: "typed", value });
          }}
          onKeyboard={setKeyboard}
        />
      );
  }
  return (
    <div className={preview.question}>
      <div
        className={
          keyboard === null ? preview.questionWhole : preview.questionTop
        }
      >
        <div className={preview.top}>
          <BackButton onBack={onBack} />
          <Steps {...step} />
        </div>
        <p className={preview.questionTitle}>{field.title}</p>
        {body}
      </div>
      {keyboard !== null && <KioskKeyboard open={keyboard} />}
    </div>
  );
}

// Focuses an answer's box as its screen opens, as the kiosk does, without
// scrolling the dashboard to it.
function useFocusOnOpen() {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  return input;
}

// A typed answer and Next, checked as the API checks it.
function Typed({
  field,
  given,
  onAnswer,
  onKeyboard,
}: {
  field: KioskField;
  given: string;
  onAnswer: (value: string | null) => void;
  onKeyboard: (open: OpenKeyboard | null) => void;
}) {
  const [text, setText] = useState(given);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useFocusOnOpen();
  const next = useRef<HTMLButtonElement>(null);
  // A date is picked, not typed; the rest are typed on the iPad's keyboard,
  // its return key doing what Next does. (A plain text box, as the keys
  // type at the caret, which an email box doesn't have.)
  const keyboard = keyboardForField(field.type);
  const empty = text.trim() === "";

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const checked = checkTyped(field, text);
    if ("problem" in checked) setProblem(checked.problem);
    else onAnswer(checked.value);
  }

  return (
    <form className={styles.typedForm} onSubmit={submit} noValidate>
      <div className={preview.typed}>
        <div className={preview.answerBox}>
          <input
            ref={input}
            className={styles.input}
            type={field.type === "DATE" ? "date" : "text"}
            {...(keyboard !== null &&
              opensKeyboard(keyboard, onKeyboard, () => {
                next.current?.click();
              }))}
            value={text}
            placeholder={field.placeholder ?? ""}
            aria-label={field.title}
            aria-invalid={problem !== null}
            autoComplete="off"
            onChange={(event) => {
              setText(event.target.value);
              setProblem(null);
            }}
          />
        </div>
        <button
          ref={next}
          type="submit"
          className={preview.next}
          disabled={field.required && empty}
        >
          {!field.required && empty ? "Skip" : "Next"}
          <ChevronRightIcon className={preview.backIcon} />
        </button>
      </div>
      {problem !== null && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

// "Who are you here to see?": the search, and what it finds. It asks the
// API, which searches as the kiosk does, from the setup as it is now: as
// the visitor types, once there are enough letters, a moment after the
// last key.
const SEARCH_PAUSE_MS = 150;

type Found =
  | { state: "ok"; results: HostPick[]; more: boolean }
  | { state: "failed"; message: string };

function HostSearch({
  field,
  siteId,
  buttonId,
  scope,
  given,
  onPick,
  onKeyboard,
}: {
  field: KioskField;
  siteId: number;
  buttonId: number;
  scope: HostScope | undefined;
  given: TryAnswer | undefined;
  onPick: (pick: HostPick) => void;
  onKeyboard: (open: OpenKeyboard | null) => void;
}) {
  const [query, setQuery] = useState(
    given?.kind === "host" ? given.pick.name : "",
  );
  // What the latest search found, and what it searched for.
  const [found, setFound] = useState<{ query: string; found: Found } | null>(
    null,
  );
  const input = useFocusOnOpen();
  const searching = query.trim();
  const enough = searching.length >= HOST_SEARCH.queryMin;

  useEffect(() => {
    if (!enough) return;
    let current = true;
    const timer = setTimeout(() => {
      void searchKioskHosts(siteId, buttonId, searching).then((result) => {
        // A newer search has started: this answer is out of date.
        if (!current) return;
        setFound({
          query: searching,
          found:
            result.state === "ok"
              ? { state: "ok", ...result.data }
              : {
                  state: "failed",
                  message:
                    result.state === "refused"
                      ? result.message
                      : "The search isn't working just now. Try again.",
                },
        });
      });
    }, SEARCH_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [siteId, buttonId, searching, enough]);

  // The last answer shows until the next comes, as the kiosk's does.
  const shown = enough ? found?.found : undefined;
  return (
    <>
      <div className={preview.answerBox}>
        <SearchIcon className={preview.answerIcon} />
        <input
          ref={input}
          className={styles.input}
          type="search"
          {...opensKeyboard(NAME_SEARCH, onKeyboard)}
          value={query}
          placeholder={field.placeholder ?? hostSearchHint(scope ?? null)}
          aria-label={field.title}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      <div className={styles.scroll}>
        {shown === undefined ? null : shown.state === "failed" ? (
          <p className={styles.problem} role="alert">
            {shown.message}
          </p>
        ) : shown.results.length === 0 ? (
          <p className={styles.muted}>
            No one matches. Check the spelling, or ask at reception.
          </p>
        ) : (
          <>
            <ul className={styles.rows} aria-label="Found">
              {shown.results.map((pick) => (
                <li
                  key={
                    pick.kind === "PERSON"
                      ? `person-${String(pick.personId)}`
                      : `department-${String(pick.departmentId)}`
                  }
                >
                  <button
                    type="button"
                    className={styles.row}
                    onClick={() => {
                      onPick(pick);
                    }}
                  >
                    <span className={styles.badge} aria-hidden="true">
                      {pick.kind === "PERSON" ? (
                        initials(pick.name)
                      ) : (
                        <PeopleIcon className={styles.badgeIcon} />
                      )}
                    </span>
                    <span className={styles.rowName}>
                      {pick.name}
                      {pick.kind === "PERSON" && pick.basedAt !== null && (
                        <span className={styles.basedAt}>
                          Based at {pick.basedAt}
                        </span>
                      )}
                    </span>
                    <span className={styles.rowDetail}>{pickDetail(pick)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {shown.more && (
              <p className={styles.muted}>
                More match than are shown. Type more of the name.
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}

// Answers to tap: yes or no, a choice's answers, the couriers.
function Picks({
  options,
  picked,
  onPick,
  skip,
  wide = false,
  logos,
}: {
  options: readonly string[];
  picked: string | undefined;
  onPick: (option: string) => void;
  skip: ReactNode;
  wide?: boolean;
  // The couriers' logos, by option.
  logos?: readonly (string | null)[];
}) {
  return (
    <div className={styles.scroll}>
      <div className={wide ? preview.couriers : preview.choices}>
        {options.map((option, index) => (
          <button
            key={index}
            type="button"
            className={classes(preview.choice, styles.tap)}
            aria-pressed={option === picked}
            onClick={() => {
              onPick(option);
            }}
          >
            {logos === undefined ? (
              option
            ) : (
              <CourierTile
                courier={{ name: option, logoUrl: logos[index] ?? null }}
              />
            )}
          </button>
        ))}
      </div>
      {skip}
    </div>
  );
}

// The photo: the camera's oval and a countdown. The camera isn't used.
function Photo({
  taken,
  onUse,
  skip,
}: {
  taken: boolean;
  onUse: () => void;
  skip: ReactNode;
}) {
  const [count, setCount] = useState<number | null>(null);
  const [done, setDone] = useState(taken);
  useEffect(() => {
    if (count === null) return;
    const timer = setTimeout(() => {
      if (count > 1) {
        setCount(count - 1);
      } else {
        setCount(null);
        setDone(true);
      }
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [count]);
  return (
    <div className={preview.photo}>
      <div className={preview.photoCamera}>
        <div
          className={classes(preview.face, styles.oval, done && styles.taken)}
        >
          {count !== null && <span className={styles.count}>{count}</span>}
        </div>
      </div>
      <div className={preview.photoSide}>
        <span className={preview.hint}>
          {done
            ? "Your photo is taken."
            : "Line your face up with the oval. The camera isn't used while you try the kiosk."}
        </span>
        {done ? (
          <>
            <button type="button" className={preview.next} onClick={onUse}>
              Use this photo
            </button>
            <button
              type="button"
              className={styles.skip}
              onClick={() => {
                setDone(false);
                setCount(3);
              }}
            >
              Retake
            </button>
          </>
        ) : (
          <button
            type="button"
            className={preview.next}
            disabled={count !== null}
            onClick={() => {
              setCount(3);
            }}
          >
            Take photo
          </button>
        )}
        {skip}
      </div>
    </div>
  );
}

// A delivery to dispatch: where the driver goes, before anyone is told.
function DirectionsScreen({
  courier,
  directions,
  photoUrl,
  onBack,
  onNext,
}: {
  courier: KioskCourier;
  directions: string | null;
  photoUrl: string | null;
  onBack: () => void;
  onNext: () => void;
}) {
  return (
    <div className={styles.screen}>
      <div className={preview.top}>
        <BackButton onBack={onBack} />
      </div>
      <p className={styles.heading}>Where to go</p>
      <DirectionsBody
        courier={courier.name}
        directions={directions}
        photoUrl={photoUrl}
      />
      <div className={styles.end}>
        <button type="button" className={preview.next} onClick={onNext}>
          Next
          <ChevronRightIcon className={preview.backIcon} />
        </button>
      </div>
    </div>
  );
}

// Counts down to the home screen; Done goes now.
function useBackHomeIn(seconds: number, onDone: () => void) {
  const [left, setLeft] = useState(seconds);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const timer = setInterval(() => {
      setLeft((current) => current - 1);
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (left <= 0) done.current();
  }, [left]);
  return Math.max(left, 0);
}

function ThanksScreen({
  button,
  hostName,
  onDone,
}: {
  button: AskingButton;
  hostName: string | null;
  onDone: () => void;
}) {
  const left = useBackHomeIn(THANKS_SECONDS, onDone);
  return (
    <div className={classes(styles.screen, styles.centred)}>
      <span className={styles.tick}>
        <CheckIcon className={styles.tickIcon} />
      </span>
      <p className={styles.heading}>{button.thanksHeader}</p>
      <p className={styles.body}>{button.thanksBody}</p>
      <p className={styles.status}>
        {hostName === null
          ? "Nobody is told while you try the kiosk."
          : `On the iPad, this visit would go to ${hostName}. Nobody is told while you try it.`}
      </p>
      <button type="button" className={preview.next} onClick={onDone}>
        Done
      </button>
      <span className={styles.muted}>
        Returning to the welcome screen in {left} seconds
      </span>
    </div>
  );
}

function SignOutScreen({
  site,
  visits,
  onBack,
  onSignOut,
}: {
  site: KioskSite;
  visits: readonly TryVisit[];
  onBack: () => void;
  onSignOut: (visit: TryVisit) => void;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState<OpenKeyboard | null>(null);
  const words = query.trim().toLocaleLowerCase("en-AU");
  const shown = visits.filter((visit) =>
    visit.shortName.toLocaleLowerCase("en-AU").includes(words),
  );
  return (
    <div className={styles.overKeyboard}>
      <div className={styles.screen}>
        <div className={preview.top}>
          <BackButton onBack={onBack} />
          <span className={preview.site}>
            {visits.length === 1
              ? "1 person signed in"
              : `${String(visits.length)} people signed in`}{" "}
            at {site.displayName}
          </span>
        </div>
        <p className={styles.heading}>Tap your name to sign out</p>
        <div className={preview.answerBox}>
          <SearchIcon className={preview.answerIcon} />
          <input
            className={styles.input}
            type="search"
            {...opensKeyboard(NAME_SEARCH, setKeyboard)}
            value={query}
            placeholder="Search by name"
            aria-label="Search by name"
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        <div className={styles.scroll}>
          {visits.length === 0 ? (
            <p className={styles.muted}>
              No one is signed in. Visitors you sign in while trying the kiosk
              show here.
            </p>
          ) : (
            <ul className={styles.rows} aria-label="Signed in">
              {shown.map((visit) => (
                <li key={visit.id} className={styles.signedIn}>
                  <button
                    type="button"
                    className={styles.row}
                    aria-pressed={picked === visit.id}
                    onClick={() => {
                      setPicked(visit.id);
                    }}
                  >
                    <span className={styles.badge} aria-hidden="true">
                      {initials(visit.shortName)}
                    </span>
                    <span className={styles.rowName}>{visit.shortName}</span>
                    <span className={styles.rowDetail}>
                      {visit.hostName === null
                        ? visit.buttonLabel
                        : `Seeing ${visit.hostName}`}
                    </span>
                  </button>
                  {picked === visit.id && (
                    <button
                      type="button"
                      className={classes(preview.next, styles.signMeOut)}
                      onClick={() => {
                        onSignOut(visit);
                      }}
                    >
                      Sign me out
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <span className={styles.muted}>
          Can&rsquo;t see your name? Try searching, or ask at reception.
        </span>
      </div>
      {keyboard !== null && <KioskKeyboard open={keyboard} />}
    </div>
  );
}

function GoodbyeScreen({
  shortName,
  onDone,
}: {
  shortName: string;
  onDone: () => void;
}) {
  const left = useBackHomeIn(THANKS_SECONDS, onDone);
  return (
    <div className={classes(styles.screen, styles.centred)}>
      <span className={styles.tick}>
        <CheckIcon className={styles.tickIcon} />
      </span>
      <p className={styles.heading}>Goodbye, {shortName}</p>
      <p className={styles.body}>
        You&rsquo;re signed out. Thanks for visiting.
      </p>
      <button type="button" className={preview.next} onClick={onDone}>
        Done
      </button>
      <span className={styles.muted}>
        Returning to the welcome screen in {left} seconds
      </span>
    </div>
  );
}
