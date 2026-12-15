import {
  type Button,
  BUTTON_LIST_LIMITS,
  BUTTON_TEXT_LIMITS,
  type ButtonFieldInput,
  type ButtonInput,
  type CourierInput,
  ButtonType,
  imagePath,
  type KioskConfig,
} from "@nextreception/contract";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
} from "@primer/octicons-react";
import {
  ActionList,
  ActionMenu,
  Banner,
  Button as PrimerButton,
  Checkbox,
  FormControl,
  Label,
  Link,
  Textarea,
  TextInput,
} from "@primer/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Link as RouterLink,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
} from "react-router";
import {
  type ApiResult,
  type NotFound,
  type Refusal,
  type SendResult,
  createButton,
  deleteButton,
  fetchButton,
  fetchKioskPreview,
  fetchSiteDepartments,
  fetchSitePeople,
  saveButton,
} from "./api.js";
import {
  blanks,
  editorPaths,
  newCourier,
  FIELD_TYPES,
  HOST_SCOPES,
  ICON_CHOICES,
  inputOf,
  newQuestion,
  questionsToAdd,
  showsCouriers,
  showsFallback,
  showsHostScope,
  showsQuestions,
  showsRecipients,
  showsVisitLength,
  starter,
  type Told,
  toldOf,
  TYPED,
  visitLengths,
} from "./button-editor.js";
import { CouriersSection, type Here, RecipientsSection } from "./ButtonTold.js";
import { BUTTON_TYPES } from "./button-view.js";
import { Confirm } from "./Confirm.js";
import { ImagePicker } from "./ImagePicker.js";
import { type KioskOutlet, useKioskSetup } from "./KioskSetupPage.js";
import {
  KioskButtonsPreview,
  KioskDirectionsPreview,
  KioskQuestionPreview,
  type PreviewTile,
} from "./KioskPreview.js";
import { questionStep } from "./kiosk-view.js";
import { MenuSelect } from "./MenuSelect.js";
import { Panel } from "./Panel.js";
import { problemAbove, problemAt } from "./problems.js";
import { buttonProblem } from "./warnings-view.js";
import { Empty, Loading, ProblemWith, Refused } from "./states.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup's button editor (brief 5, G2), at /kiosk/buttons/7, or
// /kiosk/buttons/new?type=CHECK_IN for a new one: what the button shows,
// what it asks and its Thanks screen, saved whole with Save, as brief 2's
// rules are checked on the whole button; each refusal against the field it
// names. Beside it, the button screen with this button's tile marked.

export function KioskButtonEditor() {
  const outlet = useKioskSetup();
  const { buttonId = "" } = useParams();
  const { search } = useLocation();
  const back = backTo(search);

  if (buttonId === "new") {
    const type = ButtonType.safeParse(new URLSearchParams(search).get("type"));
    if (!type.success) {
      return <Gone back={back} title="Pick a type of button to add" />;
    }
    return (
      <Editor
        key={`${String(outlet.version)} new ${type.data}`}
        outlet={outlet}
        saved={null}
        start={starter(type.data)}
      />
    );
  }
  const id = Number(buttonId);
  if (!Number.isInteger(id) || id < 1) {
    return <Gone back={back} title="There's no such button" />;
  }
  return (
    <SavedButton
      key={`${String(outlet.version)} ${buttonId}`}
      outlet={outlet}
      id={id}
    />
  );
}

// Back to the list, keeping the site in the address.
function backTo(search: string): string {
  const query = new URLSearchParams(search);
  query.delete("type");
  const rest = query.toString();
  return `/kiosk/buttons${rest === "" ? "" : `?${rest}`}`;
}

function Gone({ back, title }: { back: string; title: string }) {
  return (
    <Empty
      title={title}
      action={
        <Link as={RouterLink} to={back}>
          Back to the buttons
        </Link>
      }
    />
  );
}

function SavedButton({ outlet, id }: { outlet: KioskOutlet; id: number }) {
  const { search } = useLocation();
  const [loaded, setLoaded] = useState<ApiResult<Button> | NotFound | null>(
    null,
  );
  useEffect(() => {
    const controller = new AbortController();
    fetchButton(id, controller.signal).then(setLoaded, () => {
      // Aborted: the page closed.
    });
    return () => {
      controller.abort();
    };
  }, [id]);

  if (loaded === null) return <Loading what="the button" />;
  if (
    loaded.state === "not-found" ||
    (loaded.state === "ok" && loaded.data.siteId !== outlet.site.id)
  ) {
    return (
      <Gone
        back={backTo(search)}
        title={`There's no such button at ${outlet.site.displayName}`}
      />
    );
  }
  if (loaded.state !== "ok") return <ProblemWith result={loaded} />;
  return (
    <Editor outlet={outlet} saved={loaded.data} start={inputOf(loaded.data)} />
  );
}

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

const NEW_BUTTON: Record<ButtonType, string> = {
  CHECK_IN: "New sign-in button",
  NOTIFY: "New notify-only button",
  DELIVERY: "New delivery button",
  SIGN_OUT: "New sign-out button",
};

// The button being edited, with a key for each question that stays with it
// as questions move, are added and are removed.
interface Draft {
  input: ButtonInput;
  keys: number[];
  // The couriers' keys, the same way.
  courierKeys: number[];
  // Who it tells, as shown: input.recipients is made from these.
  told: Told[];
}

function draftOf(input: ButtonInput, told: Told[]): Draft {
  return {
    input: { ...input, recipients: told.map((t) => t.input) },
    keys: keysFor(input.fields.length),
    courierKeys: keysFor(input.couriers.length),
    told,
  };
}

let nextKey = 0;
const keysFor = (count: number) =>
  Array.from({ length: count }, () => (nextKey += 1));

function Editor({
  outlet,
  saved: first,
  start,
}: {
  outlet: KioskOutlet;
  saved: Button | null;
  start: ButtonInput;
}) {
  const { site, refreshSite, saving, warnings } = outlet;
  const navigate = useNavigate();
  const { search } = useLocation();
  const back = backTo(search);
  const [saved, setSaved] = useState(first);
  const [savedInput, setSavedInput] = useState(start);
  const [savedTold, setSavedTold] = useState<Told[]>(
    () => first?.recipients.map(toldOf) ?? [],
  );
  const [draft, setDraft] = useState<Draft>(() => draftOf(start, savedTold));
  const [here, setHere] = useState<Here>({ people: null, departments: null });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState<ApiResult<KioskConfig> | null>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  // The question whose screen the preview shows, by its key; null for the
  // button screen (Luke, 15 Dec). One since removed shows the button
  // screen.
  // "directions" for a delivery's directions screen.
  const [shownKey, setShownKey] = useState<number | "directions" | null>(null);
  // Set once saved or deleted, so leaving isn't asked about.
  const leaving = useRef(false);

  const input = draft.input;
  const changed =
    saved === null || JSON.stringify(input) !== JSON.stringify(savedInput);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      changed &&
      !leaving.current &&
      currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchKioskPreview(site.id, controller.signal).then(setPreview, () => {
      // Aborted: the page closed, or a newer one is being fetched.
    });
    return () => {
      controller.abort();
    };
  }, [site.id, previewVersion]);

  // The site's people and departments, for who's told.
  const telling = showsFallback(draft.input.type);
  useEffect(() => {
    if (!telling) return;
    const controller = new AbortController();
    const aborted = () => {
      // Aborted: the page closed.
    };
    fetchSitePeople(site.id, controller.signal).then((people) => {
      setHere((current) => ({ ...current, people }));
    }, aborted);
    fetchSiteDepartments(site.id, controller.signal).then((departments) => {
      setHere((current) => ({ ...current, departments }));
    }, aborted);
    return () => {
      controller.abort();
    };
  }, [site.id, telling]);

  const set = (change: Partial<ButtonInput>) => {
    setDraft((current) => ({
      ...current,
      input: { ...current.input, ...change },
    }));
  };
  const setFields = (
    change: (fields: ButtonFieldInput[], keys: number[]) => void,
  ) => {
    setDraft((current) => {
      const fields = [...current.input.fields];
      const keys = [...current.keys];
      change(fields, keys);
      return { ...current, input: { ...current.input, fields }, keys };
    });
  };
  const setCouriers = (
    change: (couriers: CourierInput[], keys: number[]) => void,
  ) => {
    setDraft((current) => {
      const couriers = [...current.input.couriers];
      const courierKeys = [...current.courierKeys];
      change(couriers, courierKeys);
      return {
        ...current,
        input: { ...current.input, couriers },
        courierKeys,
      };
    });
  };
  const setTold = (change: (told: Told[]) => void) => {
    setDraft((current) => {
      const told = [...current.told];
      change(told);
      return {
        ...current,
        input: { ...current.input, recipients: told.map((t) => t.input) },
        told,
      };
    });
  };

  async function save() {
    const missing = blanks(input);
    const [first] = missing;
    if (first !== undefined) {
      setFailed({
        state: "refused",
        status: 400,
        code: "bad_request",
        message: first.message,
        details: missing.map(({ path }) => ({ path, rule: "required" })),
      });
      return;
    }
    setBusy(true);
    setFailed(null);
    saving(true);
    try {
      const result =
        saved === null
          ? await createButton(site.id, input)
          : await saveButton(saved.id, input);
      if (result.state !== "ok") {
        setFailed(result);
        return;
      }
      refreshSite();
      if (saved === null) {
        leaving.current = true;
        await navigate(
          `/kiosk/buttons/${String(result.data.id)}${back.slice("/kiosk/buttons".length)}`,
          { replace: true },
        );
        return;
      }
      const now = inputOf(result.data);
      const nowTold = result.data.recipients.map(toldOf);
      setSaved(result.data);
      setSavedInput(now);
      setSavedTold(nowTold);
      setDraft(draftOf(now, nowTold));
      setPreviewVersion((v) => v + 1);
    } finally {
      saving(false);
      setBusy(false);
    }
  }

  async function remove() {
    if (saved === null) return;
    saving(true);
    try {
      const result = await deleteButton(saved.id);
      setDeleting(false);
      if (result.state !== "ok") {
        setFailed(result);
        return;
      }
      refreshSite();
      leaving.current = true;
      await navigate(back);
    } finally {
      saving(false);
    }
  }

  const refusal: Refusal | null = failed?.state === "refused" ? failed : null;
  const at = (path: string) => problemAt(refusal, path);
  const above = problemAbove(refusal, editorPaths(input));
  // A routing warning for this button as published (I1).
  const warning =
    saved === null
      ? undefined
      : warnings?.buttons.find(
          (w) => w.buttonId === saved.id && w.siteId === site.id,
        );
  const { type } = input;
  const adding = questionsToAdd(type, input.fields);

  // The button screen with this button's tile as it's being edited: in its
  // place if it's on the kiosk, else at the end.
  const tile: PreviewTile = {
    id: saved?.id ?? "new",
    label: input.label,
    description: input.description,
    iconPreset: input.iconPreset,
  };
  const tiles =
    preview?.state === "ok"
      ? preview.data.buttons.some((b) => b.id === tile.id)
        ? preview.data.buttons.map((b) => (b.id === tile.id ? tile : b))
        : [...preview.data.buttons, tile]
      : [];
  const offKiosk =
    preview?.state === "ok" &&
    !preview.data.buttons.some((b) => b.id === tile.id);
  // The question shown in the preview, if any.
  const shownIndex =
    showsQuestions(type) && typeof shownKey === "number"
      ? draft.keys.indexOf(shownKey)
      : -1;
  const shownField = input.fields[shownIndex];
  const screens = showsQuestions(type)
    ? [
        { value: "buttons", label: "Button screen" },
        ...input.fields.map((field, index) => ({
          value: String(draft.keys[index]),
          label: `Question ${String(index + 1)}: ${questionName(field)}`,
        })),
        ...(showsCouriers(type)
          ? [{ value: "directions", label: "Directions" }]
          : []),
      ]
    : [];
  const showsDirections = showsCouriers(type) && shownKey === "directions";
  const couriers = input.couriers.filter(
    (courier) => courier.isActive && courier.name.trim() !== "",
  );
  // Directions are shown for a courier whose deliveries go to the people
  // told: the first of those, for the preview.
  const dispatched = couriers.find((courier) => courier.routing === "DISPATCH");
  const showDirections = () => {
    setShownKey("directions");
  };

  return (
    <div className={styles.split}>
      <form
        className={styles.form}
        aria-label={saved === null ? "New button" : `Edit ${saved.label}`}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Link as={RouterLink} to={back} className={styles.back}>
          <ChevronLeftIcon /> All buttons
        </Link>
        <div className={styles.editorTitle}>
          <h3 className={styles.heading}>
            {saved === null ? NEW_BUTTON[type] : saved.label}
          </h3>
          <Label variant="secondary">{BUTTON_TYPES[type]}</Label>
          {saved !== null && !saved.isActive && <Label>Off</Label>}
        </div>

        {failed !== null && failed.state !== "refused" && (
          <ProblemWith result={failed} />
        )}
        {above !== null && <Refused message={above} />}
        {warning !== undefined && (
          <Banner
            variant="warning"
            title="On the iPads now, it could reach nobody"
            description={`${buttonProblem(warning.problem)} Add someone who can be told, then publish.`}
          />
        )}

        <Panel as="h4" title="On the kiosk">
          <Field
            label="Label on the kiosk"
            problem={at("label")}
            input={
              <TextInput
                value={input.label}
                maxLength={BUTTON_TEXT_LIMITS.label}
                onChange={(event) => {
                  set({ label: event.target.value });
                }}
                block
              />
            }
          />
          <Field
            label="Description"
            caption={
              type === "SIGN_OUT"
                ? "The line under the label. A sign-out button can go without."
                : "The line under the label, saying when to use this button."
            }
            problem={at("description")}
            input={
              <TextInput
                value={input.description ?? ""}
                maxLength={BUTTON_TEXT_LIMITS.description}
                onChange={(event) => {
                  const text = event.target.value;
                  set({
                    description:
                      type === "SIGN_OUT" && text === "" ? null : text,
                  });
                }}
                block
              />
            }
          />
          <div>
            <MenuSelect
              label="Icon"
              options={ICON_CHOICES}
              value={input.iconPreset ?? ""}
              onChange={(icon) => {
                set({ iconPreset: icon === "" ? null : icon });
              }}
            />
            <Problem text={at("iconPreset")} />
          </div>
        </Panel>

        <Panel as="h4" title="Visits made with it">
          <Field
            label="Name in the visit log"
            caption="Shown in the visit log and exports, never on the kiosk."
            problem={at("internalName")}
            input={
              <TextInput
                value={input.internalName}
                maxLength={BUTTON_TEXT_LIMITS.internalName}
                onChange={(event) => {
                  set({ internalName: event.target.value });
                }}
                block
              />
            }
          />

          {showsHostScope(input) && (
            <div>
              <MenuSelect
                label={
                  type === "DELIVERY" ? "Drivers can pick" : "Visitors can pick"
                }
                options={HOST_SCOPES}
                value={input.hostScope}
                empty="Choose who"
                onChange={(hostScope) => {
                  set({ hostScope });
                }}
              />
              <Problem text={at("hostScope")} />
            </div>
          )}
          {showsVisitLength(type) && (
            <div>
              <MenuSelect
                label="Visit length"
                options={visitLengths(input.defaultVisitMinutes)}
                value={
                  input.defaultVisitMinutes === null
                    ? ""
                    : String(input.defaultVisitMinutes)
                }
                onChange={(minutes) => {
                  set({
                    defaultVisitMinutes:
                      minutes === "" ? null : Number(minutes),
                  });
                }}
              />
              <p className={styles.muted}>
                When the visitor is signed out, unless their host changes it.
              </p>
              <Problem text={at("defaultVisitMinutes")} />
            </div>
          )}
          {showsQuestions(type) && (
            <div>
              <FormControl>
                <Checkbox
                  checked={input.returningVisitors}
                  onChange={(event) => {
                    set({ returningVisitors: event.target.checked });
                  }}
                />
                <FormControl.Label>
                  Recognise returning visitors
                </FormControl.Label>
                <FormControl.Caption>
                  Visitors give their email first; someone who has signed in
                  before has their details filled in.
                </FormControl.Caption>
              </FormControl>
              <Problem text={at("returningVisitors")} />
            </div>
          )}
        </Panel>

        {!showsQuestions(type) ? (
          <p className={styles.muted}>
            A sign-out button asks nothing: visitors pick their name from who is
            signed in.
          </p>
        ) : (
          <Panel
            as="h4"
            title="Questions, in order"
            action={
              <ActionMenu>
                <ActionMenu.Button
                  size="small"
                  disabled={
                    adding.length === 0 ||
                    input.fields.length >= BUTTON_LIST_LIMITS.fields
                  }
                >
                  Add question
                </ActionMenu.Button>
                <ActionMenu.Overlay>
                  <ActionList>
                    {adding.map((field) => (
                      <ActionList.Item
                        key={field}
                        onSelect={() => {
                          const [key] = keysFor(1);
                          if (key === undefined) return;
                          setFields((fields, keys) => {
                            fields.push(newQuestion(field));
                            keys.push(key);
                          });
                          // The preview shows the new question's screen.
                          setShownKey(key);
                          // Asking who they're here to see needs who they
                          // can pick: people, to start with.
                          if (field === "HOST" && input.hostScope === null) {
                            set({ hostScope: "PEOPLE" });
                          }
                        }}
                      >
                        {FIELD_TYPES[field]}
                      </ActionList.Item>
                    ))}
                  </ActionList>
                </ActionMenu.Overlay>
              </ActionMenu>
            }
          >
            <Problem text={at("fields")} />
            {input.fields.length === 0 ? (
              <p className={styles.muted}>No questions yet.</p>
            ) : (
              <ol className={styles.questionList}>
                {input.fields.map((field, index) => (
                  <Question
                    key={draft.keys[index]}
                    field={field}
                    index={index}
                    count={input.fields.length}
                    shown={index === shownIndex}
                    onShow={() => {
                      setShownKey(draft.keys[index] ?? null);
                    }}
                    at={(part) => at(`fields[${String(index)}]${part}`)}
                    onChange={(next) => {
                      setFields((fields) => {
                        fields[index] = next;
                      });
                    }}
                    onMove={(by) => {
                      setFields((fields, keys) => {
                        const to = index + by;
                        const [moved] = fields.splice(index, 1);
                        const [key] = keys.splice(index, 1);
                        if (moved !== undefined && key !== undefined) {
                          fields.splice(to, 0, moved);
                          keys.splice(to, 0, key);
                        }
                      });
                    }}
                    onRemove={() => {
                      setFields((fields, keys) => {
                        fields.splice(index, 1);
                        keys.splice(index, 1);
                      });
                      // A delivery button that no longer asks who they're
                      // here to see has no one to pick from.
                      if (
                        type === "DELIVERY" &&
                        field.type === "HOST" &&
                        input.fields.filter((f) => f.type === "HOST").length ===
                          1
                      ) {
                        set({ hostScope: null });
                      }
                    }}
                  />
                ))}
              </ol>
            )}
          </Panel>
        )}

        {showsCouriers(type) && (
          <>
            <CouriersSection
              couriers={input.couriers}
              keys={draft.courierKeys}
              at={at}
              onChange={(index, courier) => {
                setCouriers((couriers) => {
                  couriers[index] = courier;
                });
              }}
              onMove={(index, by) => {
                setCouriers((couriers, keys) => {
                  const to = index + by;
                  const [moved] = couriers.splice(index, 1);
                  const [key] = keys.splice(index, 1);
                  if (moved !== undefined && key !== undefined) {
                    couriers.splice(to, 0, moved);
                    keys.splice(to, 0, key);
                  }
                });
              }}
              onRemove={(index) => {
                setCouriers((couriers, keys) => {
                  couriers.splice(index, 1);
                  keys.splice(index, 1);
                });
              }}
              onAdd={() => {
                setCouriers((couriers, keys) => {
                  couriers.push(newCourier());
                  keys.push(...keysFor(1));
                });
              }}
            />
            <Panel as="h4" title="Directions">
              <Field
                label="Directions for drivers"
                caption="Optional: shown to drivers before anyone is told, such as where to leave a parcel."
                problem={at("deliveryDirections")}
                input={
                  <Textarea
                    value={input.deliveryDirections ?? ""}
                    maxLength={BUTTON_TEXT_LIMITS.deliveryDirections}
                    onChange={(event) => {
                      const text = event.target.value;
                      set({ deliveryDirections: text === "" ? null : text });
                    }}
                    onFocus={showDirections}
                    rows={3}
                    block
                  />
                }
              />
              <ImagePicker
                kind="DIRECTIONS_PHOTO"
                imageId={input.directionsImageId ?? null}
                label="Photo"
                what="directions photo"
                caption="Optional: shown with the directions, such as the door to use. PNG, JPEG or WebP, under 8 MB."
                problem={at("directionsImageId")}
                onChange={(directionsImageId) => {
                  set({ directionsImageId });
                  showDirections();
                }}
              />
            </Panel>
          </>
        )}

        {showsRecipients(type) && (
          <RecipientsSection
            role="RECIPIENT"
            showsListProblem
            title="Who's told"
            caption={
              type === "NOTIFY"
                ? "Everyone here is emailed when a visitor uses this button. Someone away is skipped, and their backup told."
                : "Told about a delivery from a courier whose deliveries go to the people told. Someone away is skipped, and their backup told."
            }
            told={draft.told}
            siteId={site.id}
            here={here}
            at={at}
            onAdd={(told) => {
              setTold((all) => {
                all.push(told);
              });
            }}
            onRemove={(index) => {
              setTold((all) => {
                all.splice(index, 1);
              });
            }}
          />
        )}
        {showsFallback(type) && (
          <RecipientsSection
            role="FALLBACK"
            showsListProblem={!showsRecipients(type)}
            title="If nobody is left to tell"
            caption={
              type === "CHECK_IN"
                ? "The person or department the visitor picks is told, or their backup when they're away. This group is told when none of them can be."
                : "This group is told when no one above can be: each is away or gone from HRT, and so is every backup."
            }
            told={draft.told}
            siteId={site.id}
            here={here}
            at={at}
            onAdd={(told) => {
              setTold((all) => {
                all.push(told);
              });
            }}
            onRemove={(index) => {
              setTold((all) => {
                all.splice(index, 1);
              });
            }}
          />
        )}

        <Panel as="h4" title="The Thanks screen">
          <Field
            label="Thanks heading"
            caption="The last screen, once they're done."
            problem={at("thanksHeader")}
            input={
              <TextInput
                value={input.thanksHeader}
                maxLength={BUTTON_TEXT_LIMITS.thanksHeader}
                onChange={(event) => {
                  set({ thanksHeader: event.target.value });
                }}
                block
              />
            }
          />
          <Field
            label="Thanks message"
            problem={at("thanksBody")}
            input={
              <Textarea
                value={input.thanksBody}
                maxLength={BUTTON_TEXT_LIMITS.thanksBody}
                onChange={(event) => {
                  set({ thanksBody: event.target.value });
                }}
                rows={3}
                block
              />
            }
          />
        </Panel>

        <div className={styles.saveBar}>
          <PrimerButton
            type="submit"
            variant="primary"
            disabled={busy || !changed}
          >
            {saved === null ? "Add button" : "Save"}
          </PrimerButton>
          {saved !== null && (
            <PrimerButton
              disabled={busy || !changed}
              onClick={() => {
                setFailed(null);
                setDraft(draftOf(savedInput, savedTold));
              }}
            >
              Undo changes
            </PrimerButton>
          )}
          {saved !== null && (
            <PrimerButton
              variant="danger"
              className={styles.deleteButton}
              disabled={busy}
              onClick={() => {
                setDeleting(true);
              }}
            >
              Delete button
            </PrimerButton>
          )}
        </div>
        {refusal !== null && above === null ? (
          <p className={styles.failed} role="alert">
            Not saved: change what's marked above.
          </p>
        ) : (
          <p className={styles.muted}>
            Saved changes go to the iPads when you publish.
          </p>
        )}
      </form>

      <Panel
        title="Preview"
        className={styles.preview}
        action={
          screens.length > 1 ? (
            <MenuSelect
              label="Screen"
              labelHidden
              options={screens}
              value={
                showsDirections
                  ? "directions"
                  : shownField === undefined
                    ? "buttons"
                    : String(shownKey)
              }
              onChange={(value) => {
                setShownKey(
                  value === "buttons"
                    ? null
                    : value === "directions"
                      ? "directions"
                      : Number(value),
                );
              }}
            />
          ) : undefined
        }
      >
        {preview === null ? (
          <Loading what="the preview" />
        ) : preview.state !== "ok" ? (
          <ProblemWith result={preview} />
        ) : showsDirections ? (
          <KioskDirectionsPreview
            site={preview.data.site}
            courier={dispatched?.name ?? "The courier"}
            directions={input.deliveryDirections}
            photoUrl={urlOf(input.directionsImageId)}
          />
        ) : shownField !== undefined ? (
          <KioskQuestionPreview
            site={preview.data.site}
            number={shownIndex + 1}
            screen={{
              field: shownField,
              step: questionStep(input.fields, shownIndex),
              hostScope: input.hostScope,
              couriers: couriers.map((courier) => ({
                name: courier.name,
                logoUrl: urlOf(courier.logoImageId),
              })),
            }}
          />
        ) : (
          <KioskButtonsPreview
            site={preview.data.site}
            buttons={tiles}
            selected={tile.id}
          />
        )}
        <p className={styles.muted}>
          {showsDirections
            ? input.deliveryDirections === null &&
              urlOf(input.directionsImageId) === null
              ? "With no directions or photo, drivers go straight on to Thanks."
              : dispatched === undefined
                ? "Drivers see this after the questions, for a courier whose deliveries go to the people told. No courier's do yet."
                : "Drivers see this after the questions, for a courier whose deliveries go to the people told."
            : shownField !== undefined
              ? shownField.isActive
                ? `Question ${String(shownIndex + 1)} as visitors see it, as you change it.`
                : `Question ${String(shownIndex + 1)} is off, so visitors aren't asked it. It's shown to see how it looks.`
              : saved === null
                ? "A new button goes at the end of the list. It's marked here as you write it."
                : offKiosk
                  ? "This button is off, so visitors don't see it. It's shown at the end, marked, to see how it looks."
                  : "The button screen, with this button marked as you change it."}
        </p>
      </Panel>

      {deleting && saved !== null && (
        <Confirm
          title={`Delete "${saved.label}"?`}
          action="Delete button"
          danger
          onClose={() => {
            setDeleting(false);
          }}
          onConfirm={remove}
        >
          It goes from this site's setup now, and from the iPads when you
          publish. Visits made with it keep what it showed and asked.
        </Confirm>
      )}
      {blocker.state === "blocked" && (
        <Confirm
          title="Leave without saving?"
          action="Leave"
          danger
          onClose={() => {
            blocker.reset();
          }}
          onConfirm={() => {
            blocker.proceed();
            return Promise.resolve();
          }}
        >
          {saved === null
            ? "This button hasn't been added yet."
            : "Your changes to this button haven't been saved."}
        </Confirm>
      )}
    </div>
  );
}

// Where the dashboard fetches an uploaded image, if there is one.
const urlOf = (id: number | null | undefined) =>
  id === null || id === undefined ? null : imagePath(id);

// A labelled text, its caption, and its problem.
function Field({
  label,
  caption,
  problem,
  input,
}: {
  label: string;
  caption?: string;
  problem: string | null;
  input: ReactNode;
}) {
  return (
    <FormControl>
      <FormControl.Label>{label}</FormControl.Label>
      {input}
      {caption !== undefined && (
        <FormControl.Caption>{caption}</FormControl.Caption>
      )}
      {problem !== null && (
        <FormControl.Validation variant="error">
          {problem}
        </FormControl.Validation>
      )}
    </FormControl>
  );
}

// A problem under something FormControl shows none for: a menu, a
// checkbox, a list.
function Problem({ text }: { text: string | null }) {
  return text === null ? null : (
    <p className={styles.failed} role="alert">
      {text}
    </p>
  );
}

// What a question is called in the editor: what it asks, or its kind
// until that's written.
function questionName(field: ButtonFieldInput): string {
  return field.title === "" ? FIELD_TYPES[field.type] : field.title;
}

// A question's card. Clicking it, or moving into one of its boxes, shows
// its screen in the preview, and it's marked while that shows.
function Question({
  field,
  index,
  count,
  shown,
  onShow,
  at,
  onChange,
  onMove,
  onRemove,
}: {
  field: ButtonFieldInput;
  index: number;
  count: number;
  shown: boolean;
  onShow: () => void;
  at: (part: string) => string | null;
  onChange: (field: ButtonFieldInput) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  // The answers as typed, a line each, so a new line can be started.
  const [answers, setAnswers] = useState((field.options ?? []).join("\n"));
  const name = questionName(field);
  const set = (change: Partial<ButtonFieldInput>) => {
    onChange({ ...field, ...change });
  };
  const whole = at("") ?? at(".type") ?? at(".id");
  return (
    <li
      className={[
        field.isActive ? styles.question : styles.questionOff,
        shown ? styles.questionShown : "",
      ].join(" ")}
      aria-label={`Question ${String(index + 1)}: ${name}`}
      aria-current={shown ? "true" : undefined}
      onClick={onShow}
      onFocus={(event) => {
        // Into a box to type in; the buttons show it when clicked.
        if (
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement
        ) {
          onShow();
        }
      }}
    >
      <div className={styles.editorTitle}>
        <span className={styles.questionType}>
          {String(index + 1)}. {FIELD_TYPES[field.type]}
        </span>
        {!field.isActive && <Label variant="secondary">Not asked</Label>}
        <div className={styles.rowButtons}>
          <PrimerButton
            size="small"
            aria-label={`Move ${name} up`}
            disabled={index === 0}
            onClick={() => {
              onMove(-1);
            }}
          >
            <ArrowUpIcon />
          </PrimerButton>
          <PrimerButton
            size="small"
            aria-label={`Move ${name} down`}
            disabled={index === count - 1}
            onClick={() => {
              onMove(1);
            }}
          >
            <ArrowDownIcon />
          </PrimerButton>
          <PrimerButton
            size="small"
            aria-label={`Remove ${name}`}
            onClick={(event) => {
              // Not shown first: what the preview shows stays, unless it's
              // this one.
              event.stopPropagation();
              onRemove();
            }}
          >
            Remove
          </PrimerButton>
        </div>
      </div>
      <Problem text={whole} />
      <Field
        label="Question"
        problem={at(".title")}
        input={
          <TextInput
            value={field.title}
            maxLength={BUTTON_TEXT_LIMITS.fieldTitle}
            onChange={(event) => {
              set({ title: event.target.value });
            }}
            block
          />
        }
      />
      {TYPED.has(field.type) && (
        <Field
          label="Hint in the box"
          caption="Optional: an example of what to type."
          problem={at(".placeholder")}
          input={
            <TextInput
              value={field.placeholder ?? ""}
              maxLength={BUTTON_TEXT_LIMITS.placeholder}
              onChange={(event) => {
                const text = event.target.value;
                set({ placeholder: text === "" ? null : text });
              }}
              block
            />
          }
        />
      )}
      {field.type === "CHOICE" && (
        <Field
          label="Answers to pick from"
          caption="One on each line."
          problem={at(".options")}
          input={
            <Textarea
              value={answers}
              onChange={(event) => {
                setAnswers(event.target.value);
                set({
                  options: event.target.value
                    .split("\n")
                    .map((line) => line.trim())
                    .filter((line) => line !== ""),
                });
              }}
              rows={4}
              block
            />
          }
        />
      )}
      <div className={styles.checks}>
        <FormControl>
          <Checkbox
            checked={field.required}
            onChange={(event) => {
              set({ required: event.target.checked });
            }}
          />
          <FormControl.Label>Visitors must answer it</FormControl.Label>
        </FormControl>
        <FormControl>
          <Checkbox
            checked={field.isActive}
            onChange={(event) => {
              set({ isActive: event.target.checked });
            }}
          />
          <FormControl.Label>Ask it</FormControl.Label>
          <FormControl.Caption>
            Off keeps it here without asking it.
          </FormControl.Caption>
        </FormControl>
      </div>
      <Problem text={at(".required") ?? at(".isActive")} />
    </li>
  );
}
