import { Heading } from "@primer/react";
import { type ReactNode, useId } from "react";
import styles from "./Panel.module.css";

// A bordered section, as GitHub's settings boxes (Luke, 15 Dec): a header
// strip with its heading, an optional line under it and an optional action
// at its end, then its contents. Every page's sections use it, so they
// look alike.
export function Panel({
  title,
  as = "h3",
  description,
  action,
  children,
  className,
}: {
  title: ReactNode;
  as?: "h2" | "h3" | "h4";
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      className={[styles.panel, className ?? ""].join(" ")}
      aria-labelledby={id}
    >
      <div className={styles.header}>
        <div className={styles.titles}>
          <Heading as={as} id={id} className={styles.title}>
            {title}
          </Heading>
          {description !== undefined && (
            <p className={styles.description}>{description}</p>
          )}
        </div>
        {action !== undefined && <div className={styles.action}>{action}</div>}
      </div>
      <div className={styles.body}>{children}</div>
    </section>
  );
}

// Panels side by side where there's room, each at least 26rem wide.
export function PanelGrid({ children }: { children: ReactNode }) {
  return <div className={styles.grid}>{children}</div>;
}
