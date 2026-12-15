import type {
  SignOutMethod,
  VisitDetail,
  VisitTold,
} from "@nextreception/contract";
import {
  Avatar,
  Banner,
  Button,
  Dialog,
  Heading,
  Label,
  Spinner,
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
  type Refusal,
  claimVisit,
  fetchVisit,
  setVisitWindow,
  signOutVisit,
} from "./api.js";
import type { FrameContext } from "./frame-context.js";
import { problemAbove, problemAt } from "./problems.js";
import { ProblemWith, Refused } from "./states.js";
import { dayIn, formatMoment, formatTime, timeField } from "./times.js";
import { leaveTimes, nameOf, statusOf } from "./visit-view.js";
import { MenuSelect } from "./MenuSelect.js";
import styles from "./VisitPanel.module.css";

// A visit's details (brief 5, C2), in a panel over the Visits page at its
// own address (/visits/42, keeping the list's site and day): the photo,
// what happened when, the answers, who was told and how each was chosen
// (question 2). For those who may act on it (D69, D96), claim, set when
// they'll leave and sign out (confirmed first). The API decides who may;
// a hidden button is never the only guard. The words are the email links'
// pages' (brief 4), so a host reads the same in both.

// What the Visits page hands its panel: the frame's, and a way to tell
// the list a visit has changed.
export interface VisitsOutlet extends FrameContext {
  visitChanged: () => void;
  // Grows with each change to the visit the live updates tell of, and each
  // catch-up: the panel fetches the visit again when it does.
  refreshOf: (visitId: number) => number;
}

// The element to give focus back to when the panel closes: the visit's
// link in the table.
export const visitLinkId = (id: number) => `visit-link-${String(id)}`;

export function VisitPanel() {
  const { visitId } = useParams();
  const { me, site, visitChanged, refreshOf } =
    useOutletContext<VisitsOutlet>();
  const navigate = useNavigate();
  const { search } = useLocation();
  const id = Number(visitId);
  const valid = Number.isInteger(id) && id > 0;
  const refresh = valid ? refreshOf(id) : 0;

  const [loaded, setLoaded] = useState<{
    id: number;
    result: ApiResult<VisitDetail> | NotFound;
  } | null>(null);
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    fetchVisit(id, controller.signal).then(
      (result) => {
        setLoaded({ id, result });
      },
      () => {
        // Aborted: another visit opened, or the panel closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [id, valid, refresh]);

  const close = () => {
    void navigate(`/visits${search}`);
    // Back to where they were in the table.
    window.requestAnimationFrame(() => {
      document.getElementById(visitLinkId(id))?.focus();
    });
  };

  let result: ApiResult<VisitDetail> | NotFound | null = null;
  if (!valid) result = { state: "not-found" };
  else if (loaded?.id === id) result = loaded.result;

  const visit = result?.state === "ok" ? result.data : null;
  // Its own site's zone, which may not be the site picked.
  const timeZone =
    me.sites.find((s) => s.id === visit?.siteId)?.timezone ??
    site?.timezone ??
    "UTC";

  return (
    <Dialog
      title={visit === null ? "Visit" : nameOf(visit)}
      subtitle={visit?.visitorCompany ?? undefined}
      position={{ narrow: "fullscreen", regular: "right" }}
      width="large"
      onClose={close}
    >
      {result === null ? (
        <Spinner size="medium" srText="Loading the visit" />
      ) : result.state === "not-found" ? (
        <Banner
          variant="warning"
          title="There's no visit here"
          description="It may have been deleted, or it's one you can't see."
        />
      ) : visit === null ? (
        <ProblemWith result={result} />
      ) : (
        <Details
          key={visit.id}
          visit={visit}
          timeZone={timeZone}
          // Only people in HRT can claim (the API refuses anyone else), so
          // an admin who isn't in HRT isn't offered it.
          canClaim={me.personId !== null}
          onUpdated={(updated) => {
            setLoaded({ id, result: { state: "ok", data: updated } });
            visitChanged();
          }}
        />
      )}
    </Dialog>
  );
}

// The visit, as last fetched or as an action's answer gave it.
function Details({
  visit,
  timeZone,
  canClaim,
  onUpdated,
}: {
  visit: VisitDetail;
  timeZone: string;
  canClaim: boolean;
  onUpdated: (visit: VisitDetail) => void;
}) {
  // What the last action said: done but changing nothing, refused, or the
  // API out of reach.
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<
    Exclude<ApiResult<unknown>, { state: "ok" }> | Refusal | null
  >(null);

  const after = <T,>(
    result: ApiResult<T> | Refusal,
    use: (data: T) => void,
  ) => {
    if (result.state === "ok") {
      setProblem(null);
      use(result.data);
    } else {
      setNote(null);
      setProblem(result);
    }
  };

  // A refusal the time field doesn't show goes above.
  const refusedAbove =
    problem?.state === "refused" ? problemAbove(problem, ["until"]) : null;
  const status = statusOf(visit);
  const canChange = visit.canAct && visit.status === "SIGNED_IN";
  const when = (at: string) =>
    dayIn(timeZone, at) === dayIn(timeZone, new Date())
      ? formatTime(at, timeZone)
      : formatMoment(at, timeZone);

  return (
    <div className={styles.details}>
      <div className={styles.top}>
        {visit.hasPhoto && (
          <Avatar
            square
            size={96}
            src={`/api/visits/${String(visit.id)}/photo`}
            alt={`Photo of ${nameOf(visit)}`}
          />
        )}
        <Label variant={status.variant}>{status.label}</Label>
      </div>

      {note !== null && <Banner variant="info" title={note} />}
      {problem !== null && problem.state !== "refused" && (
        <ProblemWith result={problem} />
      )}
      {refusedAbove !== null && <Refused message={refusedAbove} />}

      {canChange && (
        <Actions
          visit={visit}
          timeZone={timeZone}
          canClaim={canClaim}
          refusal={problem?.state === "refused" ? problem : null}
          onClaim={async () => {
            after(await claimVisit(visit.id), (claim) => {
              onUpdated(claim.visit);
              setNote(
                claim.alreadyClaimed
                  ? `${claim.visit.claimedByName ?? "Someone"} had already claimed them.`
                  : "You've claimed this visitor. Anyone else who was told is being emailed that it's handled.",
              );
            });
          }}
          onWindow={async (until) => {
            after(await setVisitWindow(visit.id, until), (updated) => {
              onUpdated(updated);
              setNote(
                updated.expectedOutAt === null
                  ? null
                  : `They're expected to leave at ${formatTime(updated.expectedOutAt, timeZone)}.`,
              );
            });
          }}
          onSignOut={async () => {
            after(await signOutVisit(visit.id), (signOut) => {
              onUpdated(signOut.visit);
              setNote(
                signOut.alreadySignedOut
                  ? "They'd already signed out."
                  : `${nameOf(signOut.visit)} is signed out.`,
              );
            });
          }}
        />
      )}

      <dl className={styles.facts}>
        <Fact term="Type">{visit.buttonLabel}</Fact>
        {visit.hostName !== null && (
          <Fact term="Here for">{visit.hostName}</Fact>
        )}
        {visit.courierName !== null && (
          <Fact term="Courier">{visit.courierName}</Fact>
        )}
        <Fact term={visit.status === "DELIVERED" ? "Delivered" : "Signed in"}>
          {when(visit.signedInAt)}, at {visit.deviceName}
        </Fact>
        {visit.claimedByName !== null && visit.claimedAt !== null && (
          <Fact term="Claimed">
            By {visit.claimedByName}, {when(visit.claimedAt)}
          </Fact>
        )}
        {visit.status === "SIGNED_IN" && visit.expectedOutAt !== null && (
          <Fact term="Leaving by">{when(visit.expectedOutAt)}</Fact>
        )}
        {visit.signedOutAt !== null && (
          <Fact term="Signed out">
            {when(visit.signedOutAt)}
            {visit.signOutMethod !== null &&
              `, ${howSignedOut(visit.signOutMethod, visit.signedOutBy)}`}
          </Fact>
        )}
      </dl>

      {visit.answers.length > 0 && (
        <section>
          <Heading as="h3" variant="small" className={styles.heading}>
            Their answers
          </Heading>
          <dl className={styles.facts}>
            {visit.answers.map((answer) => (
              <Fact key={answer.position} term={answer.title}>
                {answer.value}
              </Fact>
            ))}
          </dl>
        </section>
      )}

      <section>
        <Heading as="h3" variant="small" className={styles.heading}>
          Who was told
        </Heading>
        {visit.told.length === 0 ? (
          <p className={styles.muted}>Nobody was emailed about this visit.</p>
        ) : (
          <ul className={styles.told}>
            {visit.told.map((told, index) => (
              <Told key={index} told={told} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Actions({
  visit,
  timeZone,
  canClaim,
  refusal,
  onClaim,
  onWindow,
  onSignOut,
}: {
  visit: VisitDetail;
  timeZone: string;
  canClaim: boolean;
  refusal: Refusal | null;
  onClaim: () => Promise<void>;
  onWindow: (until: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  // The times it can be set to: quarter hours from now to the latest the
  // API takes, and the time it's set to now.
  const times = leaveTimes(
    new Date(),
    visit.latestLeave,
    visit.expectedOutAt,
  ).map((at) => ({
    value: timeField(at, timeZone),
    label: formatTime(at, timeZone),
  }));
  const [confirming, setConfirming] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };
  const untilProblem = problemAt(refusal, "until");

  return (
    <section className={styles.actions} aria-label="What you can do">
      {canClaim && visit.claimedByName === null && (
        <div>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run(onClaim);
            }}
          >
            Claim this visitor
          </Button>
          <p className={styles.muted}>
            Lets anyone else who was told know you're looking after them.
          </p>
        </div>
      )}

      <div className={styles.window}>
        <MenuSelect
          label="Leaving at"
          options={times}
          value={
            visit.expectedOutAt === null
              ? null
              : timeField(visit.expectedOutAt, timeZone)
          }
          onChange={(until) => {
            void run(() => onWindow(until));
          }}
          disabled={busy || times.length === 0}
          empty="Not set"
        />
        <p className={styles.muted}>
          {times.length === 0
            ? "It's too late to change it today."
            : "They'll be signed out then, unless they sign out first."}
        </p>
        {untilProblem !== null && (
          <p className={styles.failed} role="alert">
            {untilProblem}
          </p>
        )}
      </div>

      <div>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => {
            setConfirming(true);
          }}
        >
          Sign out
        </Button>
      </div>
      {confirming && (
        <Dialog
          title={`Sign ${nameOf(visit)} out?`}
          onClose={() => {
            setConfirming(false);
          }}
          footerButtons={[
            {
              content: "Cancel",
              onClick: () => {
                setConfirming(false);
              },
            },
            {
              buttonType: "danger",
              content: "Sign them out",
              onClick: () => {
                setConfirming(false);
                void run(onSignOut);
              },
            },
          ]}
        >
          Do this once they've left, so they're not on the evacuation list.
        </Dialog>
      )}
    </section>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <dt className={styles.muted}>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Told({ told }: { told: VisitTold }) {
  const email = {
    SENT: "Emailed",
    SENDING: "Email not sent yet",
    FAILED: "The email couldn't be sent",
  }[told.email];
  return (
    <li>
      <div>{told.name}</div>
      {told.routeNote !== null && (
        <div className={styles.muted}>{told.routeNote}</div>
      )}
      <div className={told.email === "FAILED" ? styles.failed : styles.muted}>
        {email}
      </div>
    </li>
  );
}

// How a visit was signed out, after its time.
function howSignedOut(method: SignOutMethod, by: string | null): string {
  switch (method) {
    case "KIOSK":
      return "at the kiosk";
    case "HOST_LINK":
      return "from a link in an email";
    case "DASHBOARD":
      return by === null ? "from the dashboard" : `from the dashboard by ${by}`;
    case "VISIT_WINDOW":
      return "automatically, when their visit time ended";
    case "END_OF_DAY":
      return "automatically, at the end of the day";
  }
}
