import type {
  AwayStatus,
  BackupStatus,
  EmailChain,
  Me,
} from "@nextreception/contract";
import { Label, PageHeader, Text } from "@primer/react";
import { useEffect, useState } from "react";
import {
  type ApiResult,
  endMyAway,
  fetchMyAway,
  fetchMyBackup,
  fetchMyChain,
  removeMyBackup,
  searchMyBackupChoices,
  setMyAway,
  setMyBackup,
} from "./api.js";
import { useFrame } from "./frame-context.js";
import {
  AwaySection,
  BackupSection,
  Chain,
  Section,
} from "./person-sections.js";
import { Loading, ProblemWith } from "./states.js";
import { dayIn } from "./times.js";
import styles from "./person.module.css";

// The You page (brief 5, D3; D109), for anyone signed in: who you're
// signed in as; and, for anyone HRT has, your away period, your backup
// (found with a search of their own, D117) and who gets your emails now,
// down your backup chain as routing follows it. The email link's I'm away
// page points here.

export function YouPage() {
  const { me } = useFrame();
  return (
    <>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">You</PageHeader.Title>
        </PageHeader.TitleArea>
      </PageHeader>
      <p>
        <Text>
          You're signed in as{" "}
          {me.name === null ? (
            <Text weight="semibold">{me.email}</Text>
          ) : (
            <>
              <Text weight="semibold">{me.name}</Text> ({me.email})
            </>
          )}
          .
        </Text>{" "}
        <Label variant={me.isAdmin ? "accent" : "secondary"}>
          {me.isAdmin ? "Admin" : "Staff"}
        </Label>
      </p>
      {me.personId === null ? (
        <p className={styles.muted}>
          Your email doesn't match anyone in HRT, so you have no away period or
          backup here. If you think it should, ask an admin to check your email
          address on the People page.
        </p>
      ) : (
        <YourEmails me={me} />
      )}
    </>
  );
}

interface Yours {
  away: ApiResult<AwayStatus>;
  backup: ApiResult<BackupStatus>;
  chain: ApiResult<EmailChain>;
}

function YourEmails({ me }: { me: Me }) {
  const { warningsChanged } = useFrame();
  // Bumped after a change, to fetch everything again.
  const [version, setVersion] = useState(0);
  const [yours, setYours] = useState<Yours | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      fetchMyAway(signal),
      fetchMyBackup(signal),
      fetchMyChain(signal),
    ]).then(
      ([away, backup, chain]) => {
        setYours({ away, backup, chain });
      },
      () => {
        // Aborted: the page closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [version]);

  if (yours === null) return <Loading what="your details" />;
  const { away, backup, chain } = yours;
  if (away.state !== "ok") return <ProblemWith result={away} />;
  if (backup.state !== "ok") return <ProblemWith result={backup} />;

  // Away periods count days in your own site's zone (D91).
  const timeZone =
    me.sites.find((s) => s.id === me.siteId)?.timezone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = dayIn(timeZone, new Date());
  const changed = () => {
    setVersion((v) => v + 1);
    warningsChanged();
  };

  return (
    <div className={styles.details}>
      <Section title="Who gets your email right now">
        <Chain chain={chain} />
      </Section>
      <AwaySection
        key={`${away.data.away?.firstDay ?? ""} ${away.data.away?.lastDay ?? ""}`}
        away={away.data.away}
        today={today}
        timeZone={timeZone}
        you
        onSet={setMyAway}
        onEnd={endMyAway}
        onChanged={changed}
      />
      <BackupSection
        backupName={backup.data.backupName}
        you
        search={searchMyBackupChoices}
        onSet={setMyBackup}
        onRemove={removeMyBackup}
        onChanged={changed}
      />
    </div>
  );
}
