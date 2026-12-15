import {
  type KioskConfig,
  SITE_TEXT_LIMITS,
  type Site,
  type UpdateSiteRequest,
} from "@nextreception/contract";
import {
  Checkbox,
  FormControl,
  Radio,
  RadioGroup,
  SegmentedControl,
  Textarea,
  TextInput,
} from "@primer/react";
import { useEffect, useState } from "react";
import {
  type ApiResult,
  type SendResult,
  fetchKioskPreview,
  updateSite,
} from "./api.js";
import { type KioskOutlet, useKioskSetup } from "./KioskSetupPage.js";
import { type HomeState, KioskHomePreview } from "./KioskPreview.js";
import { HOME_LAYOUTS, IDLE_CHOICES } from "./kiosk-view.js";
import { MenuSelect } from "./MenuSelect.js";
import { Panel } from "./Panel.js";
import { problemAt } from "./problems.js";
import { Loading, ProblemWith } from "./states.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup's home screen (brief 5, F1): the site's home screen settings,
// each saved to its setup as it's changed (a text when you leave it), and
// the preview of the home screen, waiting and as someone walks up, from the
// setup's kiosk configuration with what's being typed laid over it.

// The settings this page changes.
type Home = Pick<
  Site,
  | "welcomeText"
  | "startButtonLabel"
  | "layout"
  | "showSignOutButton"
  | "wakeEnabled"
  | "idleTimeoutSeconds"
  | "themeMode"
  | "collectionNotice"
>;
type Field = keyof Home;

const homeOf = (site: Site): Home => ({
  welcomeText: site.welcomeText,
  startButtonLabel: site.startButtonLabel,
  layout: site.layout,
  showSignOutButton: site.showSignOutButton,
  wakeEnabled: site.wakeEnabled,
  idleTimeoutSeconds: site.idleTimeoutSeconds,
  themeMode: site.themeMode,
  collectionNotice: site.collectionNotice,
});

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

export function KioskHomePage() {
  const outlet = useKioskSetup();
  // Discard changes the setup under the page: start again from it.
  return <HomeScreen key={outlet.version} outlet={outlet} />;
}

function HomeScreen({ outlet }: { outlet: KioskOutlet }) {
  const { site, siteChanged, saving } = outlet;
  const [home, setHome] = useState<Home>(() => homeOf(site));
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [failed, setFailed] = useState<Failed | null>(null);
  const [preview, setPreview] = useState<ApiResult<KioskConfig> | null>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [state, setState] = useState<HomeState>("waiting");

  useEffect(() => {
    const controller = new AbortController();
    fetchKioskPreview(site.id, controller.signal).then(setPreview, () => {
      // Aborted: the page closed, or a newer change is being fetched.
    });
    return () => {
      controller.abort();
    };
  }, [site.id, previewVersion]);

  // Saves one setting; its problem, if refused, goes against its field.
  async function save<F extends Field>(field: F, value: Home[F]) {
    setHome((current) => ({ ...current, [field]: value }));
    if (value === site[field]) {
      setProblems((current) => ({ ...current, [field]: undefined }));
      return;
    }
    setFailed(null);
    saving(true);
    try {
      const update: UpdateSiteRequest = { [field]: value };
      const result = await updateSite(site.id, update);
      if (result.state === "ok") {
        siteChanged(result.data);
        setHome((current) => ({ ...current, [field]: result.data[field] }));
        setProblems((current) => ({ ...current, [field]: undefined }));
        setPreviewVersion((v) => v + 1);
      } else if (result.state === "refused") {
        // A choice that didn't save goes back to the saved one; a text
        // stays, to be fixed.
        if (typeof value !== "string") {
          setHome((current) => ({ ...current, [field]: site[field] }));
        }
        setProblems((current) => ({
          ...current,
          [field]: problemAt(result, field) ?? result.message,
        }));
      } else {
        setFailed(result);
      }
    } finally {
      saving(false);
    }
  }
  const type =
    (field: "welcomeText" | "startButtonLabel" | "collectionNotice") =>
    (event: { target: { value: string } }) => {
      setHome((current) => ({ ...current, [field]: event.target.value }));
    };
  const leave =
    (field: "welcomeText" | "startButtonLabel" | "collectionNotice") => () => {
      void save(field, home[field]);
    };
  // A checkbox's or menu's problem, under it: FormControl shows no
  // validation for a single checkbox.
  const choiceProblem = (field: Field) =>
    problems[field] === undefined ? null : (
      <p className={styles.failed} role="alert">
        {problems[field]}
      </p>
    );
  const problem = (field: Field) =>
    problems[field] === undefined ? null : (
      <FormControl.Validation variant="error">
        {problems[field]}
      </FormControl.Validation>
    );

  return (
    <div className={styles.split}>
      <form
        className={styles.form}
        aria-label="Home screen"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        {failed !== null && <ProblemWith result={failed} />}

        <Panel title="What it says">
          <FormControl>
            <FormControl.Label>Welcome heading</FormControl.Label>
            <TextInput
              value={home.welcomeText}
              maxLength={SITE_TEXT_LIMITS.welcomeText}
              onChange={type("welcomeText")}
              onBlur={leave("welcomeText")}
              block
            />
            {problem("welcomeText")}
          </FormControl>

          <FormControl>
            <FormControl.Label>Sign-in button label</FormControl.Label>
            <TextInput
              value={home.startButtonLabel}
              maxLength={SITE_TEXT_LIMITS.startButtonLabel}
              onChange={type("startButtonLabel")}
              onBlur={leave("startButtonLabel")}
              block
            />
            {problem("startButtonLabel")}
          </FormControl>

          <div>
            <MenuSelect
              label="The middle of the screen shows"
              options={HOME_LAYOUTS}
              value={home.layout}
              onChange={(layout) => {
                void save("layout", layout);
              }}
            />
            {choiceProblem("layout")}
          </div>
        </Panel>

        <Panel title="How it behaves">
          <FormControl>
            <Checkbox
              checked={home.showSignOutButton}
              onChange={(event) => {
                void save("showSignOutButton", event.target.checked);
              }}
            />
            <FormControl.Label>
              Show the "Leaving? Sign out" button on the home screen
            </FormControl.Label>
            <FormControl.Caption>
              It can only be hidden while the site has an active sign-out
              button.
            </FormControl.Caption>
          </FormControl>
          {choiceProblem("showSignOutButton")}

          <FormControl>
            <Checkbox
              checked={home.wakeEnabled}
              onChange={(event) => {
                void save("wakeEnabled", event.target.checked);
              }}
            />
            <FormControl.Label>Wake when someone walks up</FormControl.Label>
            <FormControl.Caption>
              The front camera looks for a face on the iPad itself, then shows
              the live picture with the sign-in button. Nothing is saved or sent
              until the visitor takes their photo.
            </FormControl.Caption>
          </FormControl>
          {choiceProblem("wakeEnabled")}

          <div>
            <MenuSelect
              label="Go back to the home screen after"
              options={IDLE_CHOICES}
              value={
                IDLE_CHOICES.find(
                  (choice) => choice.value === String(home.idleTimeoutSeconds),
                )?.value ?? null
              }
              onChange={(seconds) => {
                void save("idleTimeoutSeconds", Number(seconds));
              }}
            />
            <p className={styles.muted}>with no one in view or touching it.</p>
            {choiceProblem("idleTimeoutSeconds")}
          </div>
        </Panel>

        <Panel title="How it looks">
          <RadioGroup
            name="theme"
            onChange={(value) => {
              if (value === "LIGHT" || value === "DARK") {
                void save("themeMode", value);
              }
            }}
          >
            <RadioGroup.Label>Theme</RadioGroup.Label>
            <FormControl>
              <Radio value="LIGHT" checked={home.themeMode === "LIGHT"} />
              <FormControl.Label>Light</FormControl.Label>
            </FormControl>
            <FormControl>
              <Radio value="DARK" checked={home.themeMode === "DARK"} />
              <FormControl.Label>Dark</FormControl.Label>
            </FormControl>
            {problems.themeMode !== undefined && (
              <RadioGroup.Validation variant="error">
                {problems.themeMode}
              </RadioGroup.Validation>
            )}
            <RadioGroup.Caption>
              In the organisation's colours.
            </RadioGroup.Caption>
          </RadioGroup>

          <Logo
            url={preview?.state === "ok" ? preview.data.site.logoUrl : null}
          />
        </Panel>

        <Panel title="Privacy">
          <FormControl>
            <FormControl.Label>Privacy notice</FormControl.Label>
            <Textarea
              value={home.collectionNotice}
              maxLength={SITE_TEXT_LIMITS.collectionNotice}
              onChange={type("collectionNotice")}
              onBlur={leave("collectionNotice")}
              rows={6}
              block
            />
            <FormControl.Caption>
              On the home screen, so visitors read it before they sign in.
            </FormControl.Caption>
            {problem("collectionNotice")}
          </FormControl>
        </Panel>
      </form>

      <Panel
        title="Preview"
        className={styles.preview}
        action={
          <SegmentedControl aria-label="Show the home screen" size="small">
            <SegmentedControl.Button
              selected={state === "waiting"}
              onClick={() => {
                setState("waiting");
              }}
            >
              Waiting
            </SegmentedControl.Button>
            <SegmentedControl.Button
              selected={state === "walks-up"}
              onClick={() => {
                setState("walks-up");
              }}
            >
              Someone walks up
            </SegmentedControl.Button>
          </SegmentedControl>
        }
      >
        {preview === null ? (
          <Loading what="the preview" />
        ) : preview.state !== "ok" ? (
          <ProblemWith result={preview} />
        ) : (
          <KioskHomePreview
            site={{ ...preview.data.site, ...home }}
            state={state}
            now={new Date()}
          />
        )}
        <p className={styles.muted}>
          {state === "walks-up" && !home.wakeEnabled
            ? "Wake is off, so the screen stays on the home screen until someone taps it."
            : "A full-size iPad in landscape, near enough as the app draws it. It shows the changes here before they're published."}
        </p>
      </Panel>
    </div>
  );
}

// The logo is the organisation's, from the server's settings (D44), the
// same on every site's kiosk: shown here, not changed here.
function Logo({ url }: { url: string | null }) {
  return (
    <div className={styles.logoField}>
      <span className={styles.label}>Logo</span>
      {url !== null && (
        <img className={styles.logo} src={url} alt="The organisation's logo" />
      )}
      <p className={styles.muted}>
        {url === null
          ? "No logo is set. It comes from the server's settings, the same on every site's kiosk: ask whoever runs the server to add one."
          : "It comes from the server's settings, the same on every site's kiosk: ask whoever runs the server to change it."}
      </p>
    </div>
  );
}
