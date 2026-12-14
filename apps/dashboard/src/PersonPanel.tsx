import type {
  EmailChain,
  SitePeople,
  SitePerson,
} from "@nextreception/contract";
import { ArrowDownIcon } from "@primer/octicons-react";
import {
  Banner,
  Button,
  Dialog,
  FormControl,
  Heading,
  Label,
  SelectPanel,
  type SelectPanelItemInput,
  Spinner,
  TextInput,
} from "@primer/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from "react-router";
import {
  type ApiResult,
  type NotFound,
  type Refusal,
  type SendResult,
  clearEmailOverride,
  endAway,
  fetchChain,
  removeBackup,
  searchPeople,
  setAway,
  setBackup,
  setEmailOverride,
} from "./api.js";
import { DatePicker } from "./DatePicker.js";
import type { FrameContext } from "./frame-context.js";
import {
  awayText,
  chainEnding,
  comingAway,
  statusOf,
  whyPassed,
} from "./people-view.js";
import { problemAt } from "./problems.js";
import { ProblemWith } from "./states.js";
import { addDays } from "./times.js";
import styles from "./PersonPanel.module.css";

// One person (brief 5, D2), in a panel over the People page at their own
// address (/people/42, keeping the site): who gets their emails now, down
// their backup chain as routing follows it; and, for admins (D91, G1 to
// G3), their email override, away period and backup. A backup that would
// make a loop is refused, in the API's words. Each change lists the people
// again, and the chain is fetched again.

// What the People page hands its panel.
export interface PeopleOutlet extends FrameContext {
  // The site's people; null while they load, or when they couldn't be.
  people: SitePeople | null;
  // Tells the page someone changed, to list the people again.
  personChanged: () => void;
  // Grows each time the people are listed again.
  version: number;
}

// The element to give focus back to when the panel closes: the person's
// link in the table.
export const personLinkId = (id: number) => `person-link-${String(id)}`;

// The longest an away period can reach ahead (D91), as the API has it.
const AWAY_DAYS_AHEAD = 90;

export function PersonPanel() {
  const { personId } = useParams();
  const { people, site, personChanged, version } =
    useOutletContext<PeopleOutlet>();
  const navigate = useNavigate();
  const { search } = useLocation();
  const id = Number(personId);
  const valid = Number.isInteger(id) && id > 0;
  const person = valid
    ? (people?.people.find((p) => p.id === id) ?? null)
    : null;

  const [chain, setChain] = useState<{
    id: number;
    result: ApiResult<EmailChain> | NotFound;
  } | null>(null);
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    fetchChain(id, controller.signal).then(
      (result) => {
        setChain({ id, result });
      },
      () => {
        // Aborted: another person opened, or the panel closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [id, valid, version]);

  const close = () => {
    void navigate(`/people${search}`);
    window.requestAnimationFrame(() => {
      document.getElementById(personLinkId(id))?.focus();
    });
  };

  let body: ReactNode;
  if (valid && people === null) {
    body = <Spinner size="medium" srText="Loading the person" />;
  } else if (person === null || people === null || site === null) {
    body = (
      <Banner
        variant="warning"
        title="There's no one here"
        description="They may be at another site, or no longer in HRT."
      />
    );
  } else {
    body = (
      <Details
        key={person.id}
        person={person}
        today={people.today}
        siteId={site.id}
        timeZone={site.timezone}
        chain={chain?.id === id ? chain.result : null}
        onChanged={personChanged}
      />
    );
  }

  return (
    <Dialog
      title={person?.name ?? "Person"}
      subtitle={
        person === null
          ? undefined
          : `${person.departmentName} · ${person.jobTitle}`
      }
      position={{ narrow: "fullscreen", regular: "right" }}
      width="large"
      onClose={close}
    >
      {body}
    </Dialog>
  );
}

function Details({
  person,
  today,
  siteId,
  timeZone,
  chain,
  onChanged,
}: {
  person: SitePerson;
  today: string;
  siteId: number;
  timeZone: string;
  chain: ApiResult<EmailChain> | NotFound | null;
  onChanged: () => void;
}) {
  const status = statusOf(person);
  const coming = comingAway(person, today);
  return (
    <div className={styles.details}>
      <div className={styles.status}>
        <Label variant={status.variant}>{status.label}</Label>
        {coming !== null && <span className={styles.muted}>{coming}</span>}
      </div>

      <Section title="Who gets the email right now">
        <Chain chain={chain} />
      </Section>

      {person.isActive ? (
        <>
          <EmailSection person={person} onChanged={onChanged} />
          <AwaySection
            person={person}
            today={today}
            timeZone={timeZone}
            onChanged={onChanged}
          />
          <BackupSection
            person={person}
            siteId={siteId}
            onChanged={onChanged}
          />
        </>
      ) : (
        <p className={styles.muted}>
          They're no longer active in HRT, so their email, away period and
          backup can't be changed. Emails meant for them go to their backup.
        </p>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <Heading as="h3" variant="small">
        {title}
      </Heading>
      {children}
    </section>
  );
}

// The person, then each backup in turn, down to the one told; or why
// nobody is.
function Chain({ chain }: { chain: ApiResult<EmailChain> | NotFound | null }) {
  if (chain === null) {
    return <Spinner size="small" srText="Working out who gets the email" />;
  }
  if (chain.state === "not-found") return null;
  if (chain.state !== "ok") return <ProblemWith result={chain} />;
  const ending = chainEnding(chain.data);
  return (
    <>
      <ol className={styles.chain}>
        {chain.data.steps.map((step, index) => {
          const why = whyPassed(step);
          return (
            <li key={step.person.id}>
              {index > 0 && (
                <ArrowDownIcon
                  className={styles.arrow}
                  aria-label="then their backup"
                />
              )}
              <div className={why === null ? styles.told : styles.passed}>
                <span className={why === null ? undefined : styles.struck}>
                  {step.person.name}
                </span>{" "}
                {why === null ? (
                  <Label variant="success">Gets the email</Label>
                ) : (
                  <span className={styles.muted}>({why})</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {ending !== null && (
        <Banner
          variant="warning"
          title="Nobody can be told"
          description={ending}
        />
      )}
    </>
  );
}

// A change's own result: done, refused (shown against its field), or a
// problem shown as a banner.
type Problem = Exclude<ApiResult<unknown>, { state: "ok" }> | Refusal;

function useChange(onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const run = async (
    change: () => Promise<SendResult<unknown>>,
    done?: () => void,
  ) => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await change();
      if (result.state === "ok") {
        done?.();
        onChanged();
      } else {
        setProblem(result);
      }
    } finally {
      setBusy(false);
    }
  };
  const refusal = problem?.state === "refused" ? problem : null;
  const banner =
    problem !== null && problem.state !== "refused" ? (
      <ProblemWith result={problem} />
    ) : null;
  return { busy, run, refusal, banner };
}

function EmailSection({
  person,
  onChanged,
}: {
  person: SitePerson;
  onChanged: () => void;
}) {
  const { busy, run, refusal, banner } = useChange(onChanged);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState(person.email);
  const problem =
    refusal === null
      ? null
      : (problemAt(refusal, "emailOverride") ?? refusal.message);

  return (
    <Section title="Email">
      {banner}
      <div>
        <div className={styles.email}>{person.email}</div>
        <div className={styles.muted}>
          {person.emailOverridden
            ? `Set here. HRT's rule gives ${person.derivedEmail}.`
            : "Made from their name in HRT."}
        </div>
      </div>
      {editing ? (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => setEmailOverride(person.id, address.trim()),
              () => {
                setEditing(false);
              },
            );
          }}
        >
          <FormControl>
            <FormControl.Label>Email address</FormControl.Label>
            <TextInput
              type="email"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
              }}
              block
            />
            {problem !== null && (
              <FormControl.Validation variant="error">
                {problem}
              </FormControl.Validation>
            )}
          </FormControl>
          <div className={styles.buttons}>
            <Button type="submit" variant="primary" disabled={busy}>
              Save
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setAddress(person.email);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className={styles.buttons}>
          <Button
            disabled={busy}
            onClick={() => {
              setEditing(true);
            }}
          >
            Change
          </Button>
          {person.emailOverridden && (
            <Button
              disabled={busy}
              onClick={() => {
                void run(() => clearEmailOverride(person.id));
              }}
            >
              Use HRT's address
            </Button>
          )}
        </div>
      )}
    </Section>
  );
}

function AwaySection({
  person,
  today,
  timeZone,
  onChanged,
}: {
  person: SitePerson;
  today: string;
  timeZone: string;
  onChanged: () => void;
}) {
  const { busy, run, refusal, banner } = useChange(onChanged);
  const { away } = person;
  const [editing, setEditing] = useState(away === null);
  const [firstDay, setFirstDay] = useState(away?.firstDay ?? today);
  const [lastDay, setLastDay] = useState(away?.lastDay ?? today);
  const latest = addDays(today, AWAY_DAYS_AHEAD);
  const firstProblem = problemAt(refusal, "firstDay");
  const lastProblem = problemAt(refusal, "lastDay");
  const other =
    refusal !== null && firstProblem === null && lastProblem === null
      ? refusal.message
      : null;

  return (
    <Section title="Away">
      {banner}
      {away !== null && (
        <div>
          <div>{awayText(away, today)}</div>
          <div className={styles.muted}>
            Their emails go to their backup while they're away.
          </div>
        </div>
      )}
      {editing ? (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => setAway(person.id, firstDay, lastDay),
              () => {
                setEditing(false);
              },
            );
          }}
        >
          {away === null && (
            <p className={styles.muted}>
              While they're away, their emails go to their backup instead.
            </p>
          )}
          <div className={styles.days}>
            <DatePicker
              label="First day away"
              value={firstDay}
              min={today}
              max={latest}
              today={today}
              timeZone={timeZone}
              onChange={(day) => {
                setFirstDay(day);
                if (lastDay < day) setLastDay(day);
              }}
            />
            <DatePicker
              label="Last day away"
              value={lastDay}
              min={firstDay}
              max={latest}
              today={today}
              timeZone={timeZone}
              onChange={setLastDay}
            />
          </div>
          {[firstProblem, lastProblem, other].map(
            (problem) =>
              problem !== null && (
                <p key={problem} className={styles.failed} role="alert">
                  {problem}
                </p>
              ),
          )}
          <div className={styles.buttons}>
            <Button type="submit" variant="primary" disabled={busy}>
              {away === null ? "Set away" : "Save"}
            </Button>
            {away !== null && (
              <Button
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </form>
      ) : (
        away !== null && (
          <div className={styles.buttons}>
            <Button
              disabled={busy}
              onClick={() => {
                setEditing(true);
              }}
            >
              Change
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                void run(() => endAway(person.id));
              }}
            >
              {away.firstDay <= today ? "End it now" : "Cancel it"}
            </Button>
          </div>
        )
      )}
    </Section>
  );
}

interface Choice {
  id: number;
  text: string;
  description: string;
}

function BackupSection({
  person,
  siteId,
  onChanged,
}: {
  person: SitePerson;
  siteId: number;
  onChanged: () => void;
}) {
  const { busy, run, refusal, banner } = useChange(onChanged);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [found, setFound] = useState<{
    query: string;
    choices: Choice[] | "unavailable";
  } | null>(null);
  // The latest search asked, so an earlier one's answer is dropped.
  const asked = useRef("");

  const find = (query: string) => {
    setFilter(query);
    asked.current = query;
    if (query.trim() === "") return;
    void searchPeople(query.trim(), siteId).then((result) => {
      if (asked.current !== query) return;
      setFound({
        query,
        choices:
          result.state === "ok"
            ? result.data.people
                // Only someone active, and not themselves, can be a backup.
                .filter((p) => p.isActive && p.id !== person.id)
                .map((p) => ({
                  id: p.id,
                  text: p.name,
                  description: `${p.departmentName} · ${p.locationName}`,
                }))
            : "unavailable",
      });
    });
  };
  const searched = filter.trim() !== "" && found?.query === filter;
  const choices =
    searched && found.choices !== "unavailable" ? found.choices : [];

  let message;
  if (filter.trim() === "") {
    message = {
      variant: "empty" as const,
      title: "Search for someone",
      body: "Type part of their name.",
    };
  } else if (searched && found.choices === "unavailable") {
    message = {
      variant: "error" as const,
      title: "We couldn't reach the server",
      body: "Check your connection, then try again.",
    };
  } else if (searched && choices.length === 0) {
    message = {
      variant: "empty" as const,
      title: "No one found",
      body: "Try another part of their name.",
    };
  }

  return (
    <Section title="Backup">
      {banner}
      <div>
        <div>{person.backupName ?? "None"}</div>
        <div className={styles.muted}>
          Gets their emails when they can't be told: away, no longer in HRT, or
          with no email address.
        </div>
      </div>
      {refusal !== null && (
        <p className={styles.failed} role="alert">
          {refusal.message}
        </p>
      )}
      <div className={styles.buttons}>
        <SelectPanel
          title="Choose a backup"
          placeholder="Name"
          inputLabel="Search by name"
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) find("");
          }}
          renderAnchor={(props) => (
            <Button {...props} disabled={busy}>
              {person.backupName === null ? "Choose a backup" : "Change"}
            </Button>
          )}
          items={choices}
          selected={undefined}
          onSelectedChange={(item: SelectPanelItemInput | undefined) => {
            setOpen(false);
            const chosen = choices.find((c) => c.id === item?.id);
            if (chosen !== undefined) {
              void run(() => setBackup(person.id, chosen.id));
            }
          }}
          filterValue={filter}
          onFilterChange={find}
          loading={filter.trim() !== "" && !searched}
          message={message}
          width="medium"
        />
        {person.backupPersonId !== null && (
          <Button
            disabled={busy}
            onClick={() => {
              void run(() => removeBackup(person.id));
            }}
          >
            Remove
          </Button>
        )}
      </div>
    </Section>
  );
}
