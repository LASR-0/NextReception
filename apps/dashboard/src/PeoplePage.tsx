import type { HrtSyncStatus } from "@nextreception/contract";
import { Banner, Button, PageHeader, Spinner, Text } from "@primer/react";
import { useEffect, useState } from "react";
import { type ApiResult, fetchHrtSync, startHrtSync } from "./api.js";
import styles from "./PeoplePage.module.css";
import { formatWhen, lastSyncLine, startedBy } from "./sync-text.js";

// The People page. For now it holds the HRT sync: when it last ran, how it
// went, and "Sync now" for admins. The people themselves (status, email,
// backup) come in a later brief.

// How often to check on a running sync.
const POLL_MS = 2000;

interface Notice {
  variant: "info" | "warning" | "critical";
  title: string;
  description?: string;
}

export function PeoplePage({ isAdmin }: { isAdmin: boolean }) {
  const [status, setStatus] = useState<ApiResult<HrtSyncStatus> | "loading">(
    "loading",
  );
  const [pressing, setPressing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchHrtSync(controller.signal).then(setStatus, () => {
      // Aborted because the page closed: nothing to show.
    });
    return () => {
      controller.abort();
    };
  }, []);

  // While a sync runs, check on it until it finishes.
  const running =
    status !== "loading" && status.state === "ok" && status.data.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void fetchHrtSync().then(setStatus);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running]);

  async function syncNow() {
    setPressing(true);
    setNotice(null);
    const result = await startHrtSync();
    setPressing(false);
    switch (result.state) {
      case "ok":
      case "signed-out":
        setStatus(result);
        return;
      case "already-running":
        setNotice({ variant: "info", title: "A sync is already running" });
        setStatus(await fetchHrtSync());
        return;
      case "refused":
        setNotice({
          variant: "warning",
          title: "Couldn't start the sync",
          description: result.message,
        });
        return;
      case "unavailable":
        setNotice({
          variant: "critical",
          title: "Couldn't start the sync",
          description:
            "We couldn't reach the server. Check your connection, then try again.",
        });
    }
  }

  return (
    <>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">People</PageHeader.Title>
        </PageHeader.TitleArea>
        {status !== "loading" && status.state === "ok" && (
          <PageHeader.Description>
            <Text>{lastSyncLine(status.data)}</Text>
          </PageHeader.Description>
        )}
        {isAdmin && (
          <PageHeader.Actions>
            <Button
              variant="primary"
              loading={pressing || running}
              loadingAnnouncement="Syncing from HRT"
              onClick={() => void syncNow()}
            >
              Sync now
            </Button>
          </PageHeader.Actions>
        )}
      </PageHeader>
      {notice && (
        <Banner
          variant={notice.variant}
          title={notice.title}
          description={notice.description}
          onDismiss={() => {
            setNotice(null);
          }}
        />
      )}
      <SyncDetails status={status} />
    </>
  );
}

function SyncDetails({
  status,
}: {
  status: ApiResult<HrtSyncStatus> | "loading";
}) {
  if (status === "loading") {
    return <Spinner size="medium" srText="Checking the HRT sync" />;
  }
  switch (status.state) {
    case "signed-out":
      return (
        <Banner
          variant="warning"
          title="You're signed out"
          description="Your sign-in has ended. Reload the page to sign in again."
        />
      );
    case "unavailable":
      return (
        <Banner
          variant="critical"
          title="We couldn't reach the server"
          description="Check your connection, then reload the page. If it keeps happening, tell an admin."
        />
      );
    case "ok": {
      const { lastRun, running } = status.data;
      if (lastRun === null || running) return null;
      const when = `${formatWhen(lastRun.at)}, started by ${startedBy(lastRun.by)}.`;
      return lastRun.succeeded ? (
        <p>
          <Text size="small" className={styles.summary}>
            {lastRun.summary} {when}
          </Text>
        </p>
      ) : (
        <Banner
          variant="critical"
          title="The last HRT sync failed"
          description={`${lastRun.summary} ${when}`}
        />
      );
    }
  }
}
