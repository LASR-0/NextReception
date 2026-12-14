import type { RoutingWarnings, WarnedPerson } from "@nextreception/contract";
import { Banner, Dialog, Link } from "@primer/react";
import { type ReactNode, useRef, useState } from "react";
import { Link as RouterLink } from "react-router";
import {
  DEPARTMENT_PROBLEM,
  bannerText,
  buttonAddress,
  buttonProblem,
  departmentsAddress,
  personAddress,
  raisesBanner,
} from "./warnings-view.js";
import styles from "./WarningsBanner.module.css";

// The admins' banner (brief 5, I1): when a published button or a
// department on a kiosk could reach nobody now, or a backup chain loops
// (Luke, 15 Dec), it says so above every page, and Show them lists each
// with a link to where it's fixed. People away with nobody to pass to are
// listed too, but don't raise it alone.

export function WarningsBanner({
  warnings,
}: {
  warnings: RoutingWarnings | null;
}) {
  const [open, setOpen] = useState(false);
  // The Show them that opened the list, for focus to go back to: Primer's
  // Banner renders its actions twice, one hidden, so it's the one clicked.
  const opener = useRef<HTMLElement | null>(null);
  if (warnings === null || !raisesBanner(warnings)) return null;

  return (
    <>
      <Banner
        className={styles.banner}
        variant="warning"
        title="Some visitors could reach nobody"
        description={bannerText(warnings)}
        primaryAction={
          <Banner.PrimaryAction
            onClick={(event) => {
              opener.current = event.currentTarget;
              setOpen(true);
            }}
          >
            Show them
          </Banner.PrimaryAction>
        }
      />
      {open && (
        <Dialog
          title="Where emails would reach nobody now"
          subtitle="From what's published and who is away today."
          width="large"
          returnFocusRef={opener}
          onClose={() => {
            setOpen(false);
          }}
          footerButtons={[
            {
              content: "Close",
              onClick: () => {
                setOpen(false);
              },
            },
          ]}
        >
          <WarningList
            warnings={warnings}
            onGo={() => {
              setOpen(false);
            }}
          />
        </Dialog>
      )}
    </>
  );
}

function WarningList({
  warnings,
  onGo,
}: {
  warnings: RoutingWarnings;
  onGo: () => void;
}) {
  const { buttons, departments, loops, deadEnds } = warnings;
  const go = (to: string, text: string) => (
    <Link as={RouterLink} to={to} onClick={onGo}>
      {text}
    </Link>
  );
  const person = (who: WarnedPerson) => {
    const to = personAddress(who);
    return to === null ? who.name : go(to, who.name);
  };

  return (
    <div className={styles.list}>
      {buttons.length > 0 && (
        <Group title="Buttons">
          {buttons.map((warning) => (
            <li key={`${String(warning.siteId)}-${String(warning.buttonId)}`}>
              {go(buttonAddress(warning), warning.label)}{" "}
              <span className={styles.muted}>at {warning.siteName}</span>
              <p className={styles.why}>{buttonProblem(warning.problem)}</p>
            </li>
          ))}
        </Group>
      )}
      {departments.length > 0 && (
        <Group title="Departments">
          {departments.map((warning) => (
            <li
              key={`${String(warning.siteId)}-${String(warning.departmentId)}`}
            >
              {go(departmentsAddress(warning.siteId), warning.name)}{" "}
              <span className={styles.muted}>at {warning.siteName}</span>
              <p className={styles.why}>{DEPARTMENT_PROBLEM}</p>
            </li>
          ))}
        </Group>
      )}
      {loops.length > 0 && (
        <Group
          title="Backup loops"
          caption="Each is the next one's backup, back round to the first. If they're all away, nobody in it is told."
        >
          {loops.map((loop) => (
            <li key={loop.people.map((p) => p.id).join("-")}>
              {[...loop.people, loop.people[0]].map((who, index) =>
                who === undefined ? null : (
                  <span key={`${String(who.id)}-${String(index)}`}>
                    {index > 0 && " → "}
                    {person(who)}
                  </span>
                ),
              )}
            </li>
          ))}
        </Group>
      )}
      {deadEnds.length > 0 && (
        <Group
          title="Nobody to pass to"
          caption="They can't be told now, and neither can anyone down their backups. Their visitors go to the button's fallback group."
        >
          {deadEnds.map(({ person: who, reason }) => (
            <li key={who.id}>
              {person(who)}{" "}
              <span className={styles.muted}>
                {who.locationName}: {reason}
              </span>
            </li>
          ))}
        </Group>
      )}
    </div>
  );
}

function Group({
  title,
  caption,
  children,
}: {
  title: string;
  caption?: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.group} aria-label={title}>
      <h3 className={styles.heading}>{title}</h3>
      {caption !== undefined && <p className={styles.muted}>{caption}</p>}
      <ul className={styles.items}>{children}</ul>
    </section>
  );
}
