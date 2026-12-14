import type {
  EmailChain,
  SitePeople,
  SitePerson,
} from "@nextreception/contract";
import {
  Banner,
  Button,
  Dialog,
  FormControl,
  Label,
  Spinner,
  TextInput,
} from "@primer/react";
import { type ReactNode, useEffect, useState } from "react";
import {
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from "react-router";
import {
  type ApiResult,
  type NotFound,
  clearEmailOverride,
  endAway,
  fetchChain,
  removeBackup,
  searchPeople,
  setAway,
  setBackup,
  setEmailOverride,
} from "./api.js";
import type { FrameContext } from "./frame-context.js";
import {
  AwaySection,
  BackupSection,
  Chain,
  Section,
  useChange,
} from "./person-sections.js";
import { comingAway, statusOf } from "./people-view.js";
import { problemAt } from "./problems.js";
import styles from "./person.module.css";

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
            away={person.away}
            today={today}
            timeZone={timeZone}
            you={false}
            onSet={(firstDay, lastDay) => setAway(person.id, firstDay, lastDay)}
            onEnd={() => endAway(person.id)}
            onChanged={onChanged}
          />
          <BackupSection
            backupName={person.backupName}
            you={false}
            search={async (query) => {
              const result = await searchPeople(query, siteId);
              // Only someone active, and not themselves, can be a backup.
              return result.state === "ok"
                ? {
                    ...result,
                    data: {
                      ...result.data,
                      people: result.data.people.filter(
                        (p) => p.isActive && p.id !== person.id,
                      ),
                    },
                  }
                : result;
            }}
            onSet={(backupId) => setBackup(person.id, backupId)}
            onRemove={() => removeBackup(person.id)}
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
