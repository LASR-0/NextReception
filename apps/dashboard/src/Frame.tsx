import type { Me, Organisation } from "@nextreception/contract";
import { Heading, NavList, PageLayout } from "@primer/react";
import { useEffect, useState } from "react";
import { Link, Outlet, useMatch, useNavigate } from "react-router";
import { addressForHash } from "./addresses.js";
import { type ApiResult, fetchMe, fetchOrganisation } from "./api.js";
import type { FrameContext } from "./frame-context.js";
import styles from "./Frame.module.css";

// The dashboard's frame (brief 5, A): the organisation's logo or name in the
// header, the menu, and the page for the address (routes.tsx) in the
// middle. Who is signed in is fetched once here and handed to the pages.

// The menu: each page's address and its name.
const MENU = [
  { to: "/people", label: "People" },
  { to: "/you", label: "You" },
] as const;

export function Frame() {
  const [me, setMe] = useState<ApiResult<Me> | "loading">("loading");
  const [organisation, setOrganisation] = useState<Organisation | null>(null);
  useOldAddresses();

  useEffect(() => {
    const controller = new AbortController();
    const ignoreAbort = () => {
      // Aborted because the component unmounted: nothing to show.
    };
    fetchMe(controller.signal).then(setMe, ignoreAbort);
    fetchOrganisation(controller.signal).then((result) => {
      // Signed out or unavailable: the header shows just the product name,
      // and the You page says what's wrong.
      if (result.state === "ok") setOrganisation(result.data);
    }, ignoreAbort);
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (organisation !== null) {
      document.title = `Reception · ${organisation.name}`;
    }
  }, [organisation]);

  const context: FrameContext = { me };

  return (
    <PageLayout>
      <PageLayout.Header>
        <Masthead organisation={organisation} />
      </PageLayout.Header>
      <PageLayout.Pane position="start" aria-label="Menu">
        <NavList aria-label="Menu">
          {MENU.map((item) => (
            <MenuItem key={item.to} to={item.to} label={item.label} />
          ))}
        </NavList>
      </PageLayout.Pane>
      <PageLayout.Content>
        <Outlet context={context} />
      </PageLayout.Content>
    </PageLayout>
  );
}

// A menu entry: a link to its page, marked current on that page and the
// pages under it.
function MenuItem({ to, label }: { to: string; label: string }) {
  const current = useMatch({ path: to, end: false }) !== null;
  return (
    <NavList.Item as={Link} to={to} aria-current={current ? "page" : undefined}>
      {label}
    </NavList.Item>
  );
}

// Brief 1's pages were at #people and #account: a bookmark to one still
// opens its page.
function useOldAddresses() {
  const navigate = useNavigate();
  useEffect(() => {
    const address = addressForHash(window.location.hash);
    if (address !== null) void navigate(address, { replace: true });
  }, [navigate]);
}

// The logo, with the organisation's name as its text alternative, or the name
// itself when there's no logo or it won't load. Then the product name.
function Masthead({ organisation }: { organisation: Organisation | null }) {
  const [logoFailed, setLogoFailed] = useState(false);

  let brand = null;
  if (organisation !== null) {
    brand =
      organisation.logoUrl === null || logoFailed ? (
        <span>{organisation.name}</span>
      ) : (
        <img
          className={styles.logo}
          src={organisation.logoUrl}
          alt={organisation.name}
          onError={() => {
            setLogoFailed(true);
          }}
        />
      );
  }

  return (
    <Heading as="h1" variant="small" className={styles.masthead}>
      {brand} <span className={styles.product}>Reception</span>
    </Heading>
  );
}
