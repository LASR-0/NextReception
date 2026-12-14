import { Banner, Spinner } from "@primer/react";
import { Blankslate } from "@primer/react/experimental";
import type { ReactNode } from "react";
import type { ApiResult, Refusal } from "./api.js";
import styles from "./states.module.css";

// What a page shows instead of its content (brief 5, A5): while it loads,
// when there's nothing to show, and when the API couldn't answer. The
// frame uses the same signed-out and unreachable banners.

// While something loads, e.g. what="visits" reads "Loading visits".
export function Loading({ what }: { what: string }) {
  return (
    <div className={styles.loading}>
      <Spinner size="medium" srText={`Loading ${what}`} />
    </div>
  );
}

// Nothing to show: what's missing, why or what to do, and at most one way
// on (a link or a button the page passes).
export function Empty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Blankslate border>
      <Blankslate.Heading as="h3">{title}</Blankslate.Heading>
      {description !== undefined && (
        <Blankslate.Description>{description}</Blankslate.Description>
      )}
      {action}
    </Blankslate>
  );
}

export function SignedOut() {
  return (
    <Banner
      variant="warning"
      title="You're signed out"
      description="Your sign-in has ended. Reload the page to sign in again."
      primaryAction={
        <Banner.PrimaryAction
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload
        </Banner.PrimaryAction>
      }
    />
  );
}

export function Unreachable() {
  return (
    <Banner
      variant="critical"
      title="We couldn't reach the server"
      description="Check your connection, then reload the page. If it keeps happening, tell an admin."
    />
  );
}

// A refusal of a whole request, or what of it no field shows (problems.ts):
// the API's own message, which is written to be shown.
export function Refused({ message }: { message: string }) {
  return (
    <Banner variant="critical" title="That didn't work" description={message} />
  );
}

// The banner for a result that isn't ok, or nothing when it is.
export function ProblemWith({
  result,
}: {
  result: ApiResult<unknown> | Refusal;
}) {
  switch (result.state) {
    case "ok":
      return null;
    case "signed-out":
      return <SignedOut />;
    case "unavailable":
      return <Unreachable />;
    case "refused":
      return <Refused message={result.message} />;
  }
}
