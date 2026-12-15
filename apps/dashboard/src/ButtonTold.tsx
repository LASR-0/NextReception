import {
  BUTTON_LIST_LIMITS,
  BUTTON_TEXT_LIMITS,
  type CourierInput,
  type PersonSummary,
  type RecipientRole,
  recipientKey,
  type SiteDepartmentList,
  type SitePeople,
} from "@nextreception/contract";
import { ArrowDownIcon, ArrowUpIcon } from "@primer/octicons-react";
import {
  Button,
  Checkbox,
  FormControl,
  SelectPanel,
  type SelectPanelItemInput,
  TextInput,
} from "@primer/react";
import { useRef, useState } from "react";
import { type ApiResult, searchPeople } from "./api.js";
import {
  COURIER_ROUTES,
  jobTitles,
  managersHere,
  RECIPIENT_KINDS,
  reachText,
  type Told,
  toldDepartment,
  toldJobTitle,
  toldPerson,
} from "./button-editor.js";
import { ImagePicker } from "./ImagePicker.js";
import { MenuSelect } from "./MenuSelect.js";
import { Panel } from "./Panel.js";
import styles from "./KioskSetup.module.css";

// The button editor's people to tell and couriers (brief 5, G3): each
// recipient of three kinds (D85) with who it reaches now, picked from
// HRT's people, the site's departments and the job titles held here; and a
// delivery button's couriers, in order, with where each one's deliveries go
// (D66).

// The site's people and departments, for picking and for who each reaches
// (null while they're fetched).
export interface Here {
  people: ApiResult<SitePeople> | null;
  departments: ApiResult<SiteDepartmentList> | null;
}

type At = (path: string) => string | null;

export function RecipientsSection({
  role,
  title,
  caption,
  told,
  siteId,
  here,
  at,
  onAdd,
  onRemove,
  showsListProblem,
}: {
  role: RecipientRole;
  title: string;
  caption: string;
  // Every recipient on the button, in both roles: a problem's path counts
  // them all.
  told: readonly Told[];
  siteId: number;
  here: Here;
  at: At;
  onAdd: (told: Told) => void;
  onRemove: (index: number) => void;
  // Whether a problem with the whole list goes here: the first list shown.
  showsListProblem: boolean;
}) {
  const listed = told.flatMap((t, index) =>
    t.input.role === role ? [{ told: t, index }] : [],
  );
  const taken = new Set(listed.map(({ told: t }) => recipientKey(t.input)));
  const full = told.length >= BUTTON_LIST_LIMITS.recipients;
  const people = here.people?.state === "ok" ? here.people.data.people : null;
  const departments =
    here.departments?.state === "ok" ? here.departments.data.departments : null;
  // The people found by the last search, to make the one picked from.
  const found = useRef(new Map<string, PersonSummary>());

  const unavailable = (list: ApiResult<unknown> | null) =>
    list !== null && list.state !== "ok";

  return (
    <Panel as="h4" title={title} description={caption}>
      {showsListProblem && <Problem text={at("recipients")} />}
      {listed.length === 0 ? (
        <p className={styles.muted}>No one yet.</p>
      ) : (
        <ul className={styles.buttonList} aria-label={title}>
          {listed.map(({ told: t, index }) => {
            const path = `recipients[${String(index)}]`;
            const reach = reachText(t);
            const problem =
              at(path) ??
              at(`${path}.personId`) ??
              at(`${path}.departmentId`) ??
              at(`${path}.jobTitle`) ??
              at(`${path}.role`) ??
              at(`${path}.kind`);
            return (
              <li
                key={`${recipientKey(t.input)} ${role}`}
                className={styles.buttonRow}
                aria-label={t.name}
              >
                <div className={styles.buttonText}>
                  <span className={styles.buttonLabel}>{t.name}</span>
                  <span className={styles.muted}>
                    {RECIPIENT_KINDS[t.input.kind]}
                  </span>
                  {reach !== "" && (
                    <span
                      className={
                        t.reaches.length === 0 ? styles.attention : styles.muted
                      }
                    >
                      {reach}
                    </span>
                  )}
                  <Problem text={problem} />
                </div>
                <Button
                  size="small"
                  aria-label={`Remove ${t.name}`}
                  onClick={() => {
                    onRemove(index);
                  }}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className={styles.rowButtons}>
        <PickPanel
          label="Add a person"
          title="Add a person to tell"
          inputLabel="Search by name"
          disabled={full}
          find={async (query) => {
            if (query.trim() === "") return null;
            const result = await searchPeople(query.trim(), siteId);
            if (result.state !== "ok") return "unavailable";
            found.current = new Map(
              result.data.people.map((p) => [String(p.id), p]),
            );
            return result.data.people.map((p) => {
              const taking = taken.has(`PERSON ${String(p.id)}`);
              return {
                id: String(p.id),
                text: p.name,
                description: taking
                  ? "Already here"
                  : p.isActive
                    ? `${p.departmentName} · ${p.locationName}`
                    : "No longer active in HRT",
                disabled: taking || !p.isActive,
              };
            });
          }}
          empty={{
            title: "Search for someone",
            body: "Type part of their name.",
          }}
          none={{
            title: "No one found",
            body: "Try another part of their name.",
          }}
          onPick={(chosen) => {
            const person = found.current.get(chosen);
            if (person !== undefined) onAdd(toldPerson(person, role));
          }}
        />
        <PickPanel
          label="Add a department"
          title="Add a department's managers"
          inputLabel="Filter by name"
          disabled={full || departments === null || people === null}
          find={(query) => {
            if (unavailable(here.departments) || unavailable(here.people)) {
              return Promise.resolve("unavailable");
            }
            const words = query.trim().toLocaleLowerCase("en-AU");
            return Promise.resolve(
              (departments ?? [])
                .filter((d) =>
                  d.name.toLocaleLowerCase("en-AU").includes(words),
                )
                .map((d) => {
                  const managers = managersHere(d, people ?? []);
                  const taking = taken.has(
                    `DEPARTMENT_MANAGERS ${String(d.id)}`,
                  );
                  return {
                    id: String(d.id),
                    text: d.name,
                    description: taking
                      ? "Already here"
                      : managers.length === 0
                        ? "No manager based here in HRT"
                        : `Managers here: ${managers.join(", ")}`,
                    disabled: taking || managers.length === 0,
                  };
                }),
            );
          }}
          none={{
            title: "No department found",
            body: "Try another part of its name.",
          }}
          onPick={(chosen) => {
            const department = departments?.find(
              (d) => String(d.id) === chosen,
            );
            if (department !== undefined) {
              onAdd(toldDepartment(department, people ?? [], role));
            }
          }}
        />
        <PickPanel
          label="Add a job title"
          title="Add everyone with a job title"
          inputLabel="Filter by job title"
          disabled={full || people === null}
          find={(query) => {
            if (unavailable(here.people)) {
              return Promise.resolve("unavailable");
            }
            const words = query.trim().toLocaleLowerCase("en-AU");
            return Promise.resolve(
              jobTitles(people ?? [])
                .filter(({ title: t }) =>
                  t.toLocaleLowerCase("en-AU").includes(words),
                )
                .map(({ title: t, holders }) => {
                  const taking = taken.has(
                    `JOB_TITLE ${t.toLocaleLowerCase("en-AU")}`,
                  );
                  return {
                    id: t,
                    text: t,
                    description: taking
                      ? "Already here"
                      : holders.length === 1
                        ? `1 person here: ${holders.join("")}`
                        : `${String(holders.length)} people here`,
                    disabled: taking,
                  };
                }),
            );
          }}
          none={{
            title: "No job title found",
            body: "Only job titles someone active here has in HRT are listed.",
          }}
          onPick={(chosen) => {
            const held = jobTitles(people ?? []).find(
              ({ title: t }) => t === chosen,
            );
            if (held !== undefined) {
              onAdd(toldJobTitle(held.title, held.holders, role));
            }
          }}
        />
      </div>
    </Panel>
  );
}

interface PickChoice {
  id: string;
  text: string;
  description: string;
  disabled: boolean;
}

// A choice of one from a list, filtered as it's typed: Primer's
// SelectPanel, opened by a button. `find` answers with the choices for
// what's typed, or null when there's nothing to search for yet.
function PickPanel({
  label,
  title,
  inputLabel,
  disabled,
  find,
  empty,
  none,
  onPick,
}: {
  label: string;
  title: string;
  inputLabel: string;
  disabled: boolean;
  find: (query: string) => Promise<PickChoice[] | "unavailable" | null>;
  empty?: { title: string; body: string };
  none: { title: string; body: string };
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [found, setFound] = useState<{
    query: string;
    choices: PickChoice[] | "unavailable" | null;
  } | null>(null);
  // The latest search asked, so an earlier one's answer is dropped.
  const asked = useRef("");

  const search = (query: string) => {
    setFilter(query);
    asked.current = query;
    void find(query).then((choices) => {
      if (asked.current === query) setFound({ query, choices });
    });
  };
  const searched = found?.query === filter;
  const choices = searched && Array.isArray(found.choices) ? found.choices : [];

  let message;
  if (searched && found.choices === null && empty !== undefined) {
    message = { variant: "empty" as const, ...empty };
  } else if (searched && found.choices === "unavailable") {
    message = {
      variant: "error" as const,
      title: "We couldn't reach the server",
      body: "Check your connection, then try again.",
    };
  } else if (searched && choices.length === 0) {
    message = { variant: "empty" as const, ...none };
  }

  return (
    <SelectPanel
      title={title}
      placeholderText={inputLabel}
      inputLabel={inputLabel}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) search("");
      }}
      renderAnchor={(props) => (
        <Button {...props} size="small" disabled={disabled}>
          {label}
        </Button>
      )}
      items={choices}
      selected={undefined}
      onSelectedChange={(item: SelectPanelItemInput | undefined) => {
        setOpen(false);
        const chosen = choices.find((c) => c.id === item?.id);
        if (chosen !== undefined && !chosen.disabled) onPick(chosen.id);
      }}
      filterValue={filter}
      onFilterChange={search}
      loading={!searched}
      message={message}
      // Wide enough for a department or job title and its note on one
      // line, and a fixed height, scrolled, however long the list (Luke,
      // 15 Dec).
      width="xlarge"
      height="medium"
    />
  );
}

export function CouriersSection({
  couriers,
  keys,
  at,
  onChange,
  onMove,
  onRemove,
  onAdd,
}: {
  couriers: readonly CourierInput[];
  keys: readonly number[];
  at: At;
  onChange: (index: number, courier: CourierInput) => void;
  onMove: (index: number, by: -1 | 1) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
}) {
  return (
    <Panel
      as="h4"
      title="Couriers, in order"
      description="Drivers pick theirs from these. Each courier's deliveries go to the people told, or to the person the driver picks, which needs a “Who are you here to see?” question."
      action={
        <Button
          size="small"
          disabled={couriers.length >= BUTTON_LIST_LIMITS.couriers}
          onClick={onAdd}
        >
          Add courier
        </Button>
      }
    >
      <Problem text={at("couriers")} />
      {couriers.length === 0 ? (
        <p className={styles.muted}>No couriers yet.</p>
      ) : (
        <ol className={styles.questionList}>
          {couriers.map((courier, index) => {
            const path = `couriers[${String(index)}]`;
            const name = courier.name === "" ? "New courier" : courier.name;
            const set = (change: Partial<CourierInput>) => {
              onChange(index, { ...courier, ...change });
            };
            return (
              <li
                key={keys[index]}
                className={
                  courier.isActive ? styles.question : styles.questionOff
                }
                aria-label={`Courier ${String(index + 1)}: ${name}`}
              >
                <div className={styles.editorTitle}>
                  <span className={styles.questionType}>
                    {String(index + 1)}. {name}
                  </span>
                  <div className={styles.rowButtons}>
                    <Button
                      size="small"
                      aria-label={`Move ${name} up`}
                      disabled={index === 0}
                      onClick={() => {
                        onMove(index, -1);
                      }}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      size="small"
                      aria-label={`Move ${name} down`}
                      disabled={index === couriers.length - 1}
                      onClick={() => {
                        onMove(index, 1);
                      }}
                    >
                      <ArrowDownIcon />
                    </Button>
                    <Button
                      size="small"
                      aria-label={`Remove ${name}`}
                      onClick={() => {
                        onRemove(index);
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
                <Problem text={at(path) ?? at(`${path}.id`)} />
                <FormControl>
                  <FormControl.Label>Courier name</FormControl.Label>
                  <TextInput
                    value={courier.name}
                    maxLength={BUTTON_TEXT_LIMITS.courierName}
                    onChange={(event) => {
                      set({ name: event.target.value });
                    }}
                    block
                  />
                  {at(`${path}.name`) !== null && (
                    <FormControl.Validation variant="error">
                      {at(`${path}.name`)}
                    </FormControl.Validation>
                  )}
                </FormControl>
                <ImagePicker
                  kind="COURIER_LOGO"
                  imageId={courier.logoImageId ?? null}
                  label="Logo"
                  what={`logo for ${name}`}
                  caption="Optional: shown on the courier's tile with its name. PNG, JPEG or WebP, under 8 MB."
                  problem={at(`${path}.logoImageId`)}
                  onChange={(logoImageId) => {
                    set({ logoImageId });
                  }}
                />
                <div>
                  <MenuSelect
                    label="Deliveries go to"
                    options={COURIER_ROUTES}
                    value={courier.routing}
                    onChange={(routing) => {
                      set({ routing });
                    }}
                  />
                  <Problem text={at(`${path}.routing`)} />
                </div>
                <FormControl>
                  <Checkbox
                    checked={courier.isActive}
                    onChange={(event) => {
                      set({ isActive: event.target.checked });
                    }}
                  />
                  <FormControl.Label>Drivers can pick it</FormControl.Label>
                  <FormControl.Caption>
                    Off keeps it here without showing it.
                  </FormControl.Caption>
                </FormControl>
                <Problem text={at(`${path}.isActive`)} />
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

// A problem under something FormControl shows none for.
function Problem({ text }: { text: string | null }) {
  return text === null ? null : (
    <p className={styles.failed} role="alert">
      {text}
    </p>
  );
}
