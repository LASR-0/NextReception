import {
  type Button as KioskSetupButton,
  type ButtonList,
  type KioskConfig,
  SITE_TEXT_LIMITS,
} from "@nextreception/contract";
import { ArrowDownIcon, ArrowUpIcon } from "@primer/octicons-react";
import {
  ActionList,
  ActionMenu,
  Banner,
  Button,
  FormControl,
  Label,
  Link,
  Text,
  TextInput,
} from "@primer/react";
import { useEffect, useState } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router";
import {
  type ApiResult,
  type SendResult,
  copyButton,
  fetchButtons,
  fetchKioskPreview,
  reorderButtons,
  setButtonActive,
  updateSite,
} from "./api.js";
import { ADDABLE, BUTTON_TYPES, moved } from "./button-view.js";
import { Confirm } from "./Confirm.js";
import { useFrame } from "./frame-context.js";
import { ICONS } from "./icons.js";
import { type KioskOutlet, useKioskSetup } from "./KioskSetupPage.js";
import { KioskButtonsPreview } from "./KioskPreview.js";
import { Panel } from "./Panel.js";
import { MenuSelect } from "./MenuSelect.js";
import { problemAt } from "./problems.js";
import { Empty, Loading, ProblemWith } from "./states.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup's buttons (brief 5, G1): the site's buttons in kiosk order,
// moved up and down (D110), copied to another site, turned off and on; the
// message above them; and the preview of the button screen. Each change
// saves to the setup, like the home screen's. A button's label opens it in
// the editor, and Add button starts a new one there (G2).

export function KioskButtonsPage() {
  const outlet = useKioskSetup();
  // Discard changes the setup under the page: start again from it.
  return <Buttons key={outlet.version} outlet={outlet} />;
}

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

function Buttons({ outlet }: { outlet: KioskOutlet }) {
  const { site, siteChanged, refreshSite, saving } = outlet;
  const [list, setList] = useState<ApiResult<ButtonList> | null>(null);
  const [preview, setPreview] = useState<ApiResult<KioskConfig> | null>(null);
  // Bumped after a change, to fetch the buttons and the preview again.
  const [changes, setChanges] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copying, setCopying] = useState<KioskSetupButton | null>(null);
  const [message, setMessage] = useState(site.buttonScreenText);
  const [messageProblem, setMessageProblem] = useState<string | null>(null);
  const { search } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const controller = new AbortController();
    const aborted = () => {
      // Aborted: the page closed, or a newer change is being fetched.
    };
    fetchButtons(site.id, controller.signal).then(setList, aborted);
    fetchKioskPreview(site.id, controller.signal).then(setPreview, aborted);
    return () => {
      controller.abort();
    };
  }, [site.id, changes]);

  // A change to the buttons: saved, then everything fetched again.
  async function change(run: () => Promise<SendResult<unknown>>) {
    setBusy(true);
    setFailed(null);
    setNotice(null);
    saving(true);
    try {
      const result = await run();
      if (result.state === "ok") {
        setChanges((c) => c + 1);
        refreshSite();
      } else {
        setFailed(result);
      }
      return result;
    } finally {
      saving(false);
      setBusy(false);
    }
  }

  async function saveMessage() {
    if (message === site.buttonScreenText) return;
    setMessageProblem(null);
    saving(true);
    try {
      const result = await updateSite(site.id, { buttonScreenText: message });
      if (result.state === "ok") {
        siteChanged(result.data);
        setMessage(result.data.buttonScreenText);
        setChanges((c) => c + 1);
      } else if (result.state === "refused") {
        setMessageProblem(
          problemAt(result, "buttonScreenText") ?? result.message,
        );
      } else {
        setFailed(result);
      }
    } finally {
      saving(false);
    }
  }

  const buttons = list?.state === "ok" ? list.data.buttons : null;
  const ids = buttons?.map((button) => button.id) ?? [];
  // A site has one sign-out button at most.
  const addable = ADDABLE.filter(
    (type) =>
      type !== "SIGN_OUT" ||
      !(buttons ?? []).some((button) => button.type === "SIGN_OUT"),
  );
  const editorAt = (path: string, query?: Record<string, string>) => {
    const params = new URLSearchParams(search);
    for (const [name, value] of Object.entries(query ?? {})) {
      params.set(name, value);
    }
    const rest = params.toString();
    return `/kiosk/buttons/${path}${rest === "" ? "" : `?${rest}`}`;
  };

  return (
    <div className={styles.split}>
      <div className={styles.form}>
        {failed !== null && <ProblemWith result={failed} />}
        {notice !== null && (
          <Banner
            variant="success"
            title="Copied"
            description={notice}
            onDismiss={() => {
              setNotice(null);
            }}
          />
        )}

        <Panel title="The button screen">
          <FormControl>
            <FormControl.Label>Message above the buttons</FormControl.Label>
            <TextInput
              value={message}
              maxLength={SITE_TEXT_LIMITS.buttonScreenText}
              onChange={(event) => {
                setMessage(event.target.value);
              }}
              onBlur={() => {
                void saveMessage();
              }}
              block
            />
            {messageProblem !== null && (
              <FormControl.Validation variant="error">
                {messageProblem}
              </FormControl.Validation>
            )}
          </FormControl>
        </Panel>

        <Panel
          title="Buttons"
          action={
            <ActionMenu>
              <ActionMenu.Button size="small" disabled={buttons === null}>
                Add button
              </ActionMenu.Button>
              <ActionMenu.Overlay>
                <ActionList>
                  {addable.map((type) => (
                    <ActionList.Item
                      key={type}
                      onSelect={() => {
                        void navigate(editorAt("new", { type }));
                      }}
                    >
                      {BUTTON_TYPES[type]}
                    </ActionList.Item>
                  ))}
                </ActionList>
              </ActionMenu.Overlay>
            </ActionMenu>
          }
        >
          {list === null ? (
            <Loading what="the buttons" />
          ) : buttons === null ? (
            <ProblemWith result={list} />
          ) : buttons.length === 0 ? (
            <Empty
              title="No buttons yet"
              description="Visitors pick one of these after they tap to sign in. Start one with Add button."
            />
          ) : (
            <ol
              className={styles.buttonList}
              aria-label="Buttons, in kiosk order"
            >
              {buttons.map((button, index) => (
                <ButtonRow
                  key={button.id}
                  button={button}
                  editor={editorAt(String(button.id))}
                  first={index === 0}
                  last={index === buttons.length - 1}
                  busy={busy}
                  onMove={(by) => {
                    void change(() =>
                      reorderButtons(site.id, moved(ids, index, by)),
                    );
                  }}
                  onCopy={() => {
                    setNotice(null);
                    setCopying(button);
                  }}
                  onActive={(isActive) => {
                    void change(() => setButtonActive(button.id, isActive));
                  }}
                />
              ))}
            </ol>
          )}
        </Panel>
      </div>

      <Panel title="Preview" className={styles.preview}>
        {preview === null ? (
          <Loading what="the preview" />
        ) : preview.state !== "ok" ? (
          <ProblemWith result={preview} />
        ) : (
          <KioskButtonsPreview
            site={{ ...preview.data.site, buttonScreenText: message }}
            buttons={preview.data.buttons}
          />
        )}
        <p className={styles.muted}>
          The buttons that are on, in order, as visitors see them after they tap
          to sign in.
        </p>
      </Panel>

      {copying !== null && (
        <CopyDialog
          button={copying}
          siteId={site.id}
          onClose={() => {
            setCopying(null);
          }}
          onCopy={async (to) => {
            const result = await change(() => copyButton(copying.id, to.id));
            setCopying(null);
            if (result.state === "ok") {
              setNotice(
                to.id === site.id
                  ? `"${copying.label}" is copied here, at the end of the list.`
                  : `"${copying.label}" is copied to ${to.displayName}, at the end of its list. Its departments and job titles mean the ones at ${to.displayName}: check who it tells there before publishing that site.`,
              );
            }
          }}
        />
      )}
    </div>
  );
}

function ButtonRow({
  button,
  editor,
  first,
  last,
  busy,
  onMove,
  onCopy,
  onActive,
}: {
  button: KioskSetupButton;
  // Where it's edited.
  editor: string;
  first: boolean;
  last: boolean;
  busy: boolean;
  onMove: (by: -1 | 1) => void;
  onCopy: () => void;
  onActive: (isActive: boolean) => void;
}) {
  const Icon = button.iconPreset === null ? null : ICONS[button.iconPreset];
  const headingId = `button-${String(button.id)}`;
  return (
    <li className={styles.buttonRow} aria-labelledby={headingId}>
      <span className={styles.buttonIcon} aria-hidden="true">
        {Icon !== null && <Icon />}
      </span>
      <div className={styles.buttonText}>
        <Link
          as={RouterLink}
          to={editor}
          id={headingId}
          className={styles.buttonLabel}
        >
          {button.label}
        </Link>
        <Text className={styles.muted}>
          {BUTTON_TYPES[button.type]}
          {button.internalName !== button.label && ` · ${button.internalName}`}
        </Text>
      </div>
      {!button.isActive && <Label variant="secondary">Off</Label>}
      <div className={styles.rowButtons}>
        <Button
          size="small"
          aria-label={`Move ${button.label} up`}
          disabled={busy || first}
          onClick={() => {
            onMove(-1);
          }}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          size="small"
          aria-label={`Move ${button.label} down`}
          disabled={busy || last}
          onClick={() => {
            onMove(1);
          }}
        >
          <ArrowDownIcon />
        </Button>
        <Button
          size="small"
          aria-label={`Copy ${button.label}`}
          disabled={busy}
          onClick={onCopy}
        >
          Copy
        </Button>
        <Button
          size="small"
          aria-label={`${button.isActive ? "Turn off" : "Turn on"} ${button.label}`}
          disabled={busy}
          onClick={() => {
            onActive(!button.isActive);
          }}
        >
          {button.isActive ? "Turn off" : "Turn on"}
        </Button>
      </div>
    </li>
  );
}

// Where to copy a button: any site, this one making a duplicate.
function CopyDialog({
  button,
  siteId,
  onClose,
  onCopy,
}: {
  button: KioskSetupButton;
  siteId: number;
  onClose: () => void;
  onCopy: (to: { id: number; displayName: string }) => Promise<void>;
}) {
  const { me } = useFrame();
  const others = me.sites.filter((s) => s.id !== siteId);
  const [to, setTo] = useState(String(others[0]?.id ?? siteId));
  const chosen = me.sites.find((s) => String(s.id) === to);
  return (
    <Confirm
      title={`Copy "${button.label}"`}
      action="Copy"
      onClose={onClose}
      onConfirm={() =>
        chosen === undefined ? Promise.resolve() : onCopy(chosen)
      }
    >
      <div className={styles.form}>
        <MenuSelect
          label="Copy to"
          options={me.sites.map((s) => ({
            value: String(s.id),
            label:
              s.id === siteId
                ? `${s.displayName} (a duplicate)`
                : s.displayName,
          }))}
          value={to}
          onChange={setTo}
        />
        <p className={styles.muted}>
          The copy has the same questions, couriers and people to tell, and is{" "}
          {button.isActive ? "on" : "off"} as this one is. It goes at the end of
          the list, and on the kiosk once that site is published.
        </p>
      </div>
    </Confirm>
  );
}
