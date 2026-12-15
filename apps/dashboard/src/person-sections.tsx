import type {
  AwayPeriod,
  EmailChain,
  PeopleSearchResult,
} from "@nextreception/contract";
import { ArrowDownIcon } from "@primer/octicons-react";
import {
  Banner,
  Button,
  Label,
  SelectPanel,
  type SelectPanelItemInput,
  Spinner,
} from "@primer/react";
import { type ReactNode, useRef, useState } from "react";
import type { ApiResult, NotFound, Refusal, SendResult } from "./api.js";
import { DatePicker } from "./DatePicker.js";
import { awayText, chainEnding, whyPassed } from "./people-view.js";
import { problemAt } from "./problems.js";
import { ProblemWith } from "./states.js";
import { addDays } from "./times.js";
import { Panel } from "./Panel.js";
import styles from "./person.module.css";

// What the People page's panel (D2) and the You page (D3) both show of
// someone: who gets their emails now, their away period and their backup.
// The panel changes anyone's, for admins; the You page your own. Each takes
// the calls to make, and words for "they" or "you".

// The longest an away period can reach ahead (D91), as the API has it.
const AWAY_DAYS_AHEAD = 90;

export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return <Panel title={title}>{children}</Panel>;
}

// The person, then each backup in turn, down to the one told; or why
// nobody is.
export function Chain({
  chain,
}: {
  chain: ApiResult<EmailChain> | NotFound | null;
}) {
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

export function useChange(onChanged: () => void) {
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

export function AwaySection({
  away,
  today,
  timeZone,
  you,
  onSet,
  onEnd,
  onChanged,
}: {
  away: Pick<AwayPeriod, "firstDay" | "lastDay"> | null;
  today: string;
  timeZone: string;
  // The words: "you" on the You page, "they" in the panel.
  you: boolean;
  onSet: (firstDay: string, lastDay: string) => Promise<SendResult<unknown>>;
  onEnd: () => Promise<SendResult<unknown>>;
  onChanged: () => void;
}) {
  const { busy, run, refusal, banner } = useChange(onChanged);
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
            {you
              ? "Your emails go to your backup while you're away."
              : "Their emails go to their backup while they're away."}
          </div>
        </div>
      )}
      {editing ? (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => onSet(firstDay, lastDay),
              () => {
                setEditing(false);
              },
            );
          }}
        >
          {away === null && (
            <p className={styles.muted}>
              {you
                ? "While you're away, your emails go to your backup instead."
                : "While they're away, their emails go to their backup instead."}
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
                void run(onEnd);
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

export function BackupSection({
  backupName,
  you,
  search,
  onSet,
  onRemove,
  onChanged,
}: {
  // Null for none.
  backupName: string | null;
  you: boolean;
  // People who could be the backup, by words in their name: active people
  // only, and never the person themselves.
  search: (query: string) => Promise<ApiResult<PeopleSearchResult>>;
  onSet: (backupPersonId: number) => Promise<SendResult<unknown>>;
  onRemove: () => Promise<SendResult<unknown>>;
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
    void search(query.trim()).then((result) => {
      if (asked.current !== query) return;
      setFound({
        query,
        choices:
          result.state === "ok"
            ? result.data.people.map((p) => ({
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
        <div>{backupName ?? "None"}</div>
        <div className={styles.muted}>
          {you
            ? "Gets your emails when you can't be told, such as while you're away."
            : "Gets their emails when they can't be told: away, no longer in HRT, or with no email address."}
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
              {backupName === null ? "Choose a backup" : "Change"}
            </Button>
          )}
          items={choices}
          selected={undefined}
          onSelectedChange={(item: SelectPanelItemInput | undefined) => {
            setOpen(false);
            const chosen = choices.find((c) => c.id === item?.id);
            if (chosen !== undefined) {
              void run(() => onSet(chosen.id));
            }
          }}
          filterValue={filter}
          onFilterChange={find}
          loading={filter.trim() !== "" && !searched}
          message={message}
          // Wide enough for a name and job title on one line, and a fixed
          // height, scrolled, however many are found.
          width="xlarge"
          height="medium"
        />
        {backupName !== null && (
          <Button
            disabled={busy}
            onClick={() => {
              void run(onRemove);
            }}
          >
            Remove
          </Button>
        )}
      </div>
    </Section>
  );
}
