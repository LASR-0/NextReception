import type { Me, Organisation } from "@nextreception/contract";
import {
  Banner,
  Heading,
  Label,
  NavList,
  PageHeader,
  PageLayout,
  Spinner,
  Text,
} from "@primer/react";
import { useEffect, useState } from "react";
import { type ApiResult, fetchMe, fetchOrganisation } from "./api.js";
import styles from "./App.module.css";
import { PeoplePage } from "./PeoplePage.js";

// The dashboard's pages, picked by the address's #fragment so no router is
// needed yet. People comes first: it's the one page brief 1 needs.
const PAGES = { people: "People", account: "Your account" } as const;
type Page = keyof typeof PAGES;

const pageFromHash = (): Page =>
  window.location.hash === "#account" ? "account" : "people";

function useCurrentPage(): Page {
  const [page, setPage] = useState(pageFromHash);
  useEffect(() => {
    const follow = () => {
      setPage(pageFromHash());
    };
    window.addEventListener("hashchange", follow);
    return () => {
      window.removeEventListener("hashchange", follow);
    };
  }, []);
  return page;
}

// The dashboard shell: the app frame, with the organisation's logo or name
// in the header, a menu, and the pages. More pages (visits, sites) arrive in
// later briefs.
export function App() {
  const page = useCurrentPage();
  const [me, setMe] = useState<ApiResult<Me> | "loading">("loading");
  const [organisation, setOrganisation] = useState<Organisation | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const ignoreAbort = () => {
      // Aborted because the component unmounted: nothing to show.
    };
    fetchMe(controller.signal).then(setMe, ignoreAbort);
    fetchOrganisation(controller.signal).then((result) => {
      // Signed out or unavailable: the header shows just the product name,
      // and the account section says what's wrong.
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

  return (
    <PageLayout>
      <PageLayout.Header>
        <Masthead organisation={organisation} />
      </PageLayout.Header>
      <PageLayout.Pane position="start" aria-label="Menu">
        <NavList aria-label="Menu">
          {(Object.keys(PAGES) as Page[]).map((name) => (
            <NavList.Item
              key={name}
              href={`#${name}`}
              aria-current={name === page ? "page" : undefined}
            >
              {PAGES[name]}
            </NavList.Item>
          ))}
        </NavList>
      </PageLayout.Pane>
      <PageLayout.Content>
        {page === "people" ? (
          <PeoplePage
            isAdmin={me !== "loading" && me.state === "ok" && me.data.isAdmin}
          />
        ) : (
          <>
            <PageHeader>
              <PageHeader.TitleArea>
                <PageHeader.Title as="h2">Your account</PageHeader.Title>
              </PageHeader.TitleArea>
            </PageHeader>
            <Account me={me} />
          </>
        )}
      </PageLayout.Content>
    </PageLayout>
  );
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

function Account({ me }: { me: ApiResult<Me> | "loading" }) {
  if (me === "loading") {
    return <Spinner size="medium" srText="Checking who you're signed in as" />;
  }

  switch (me.state) {
    case "ok":
      return (
        <p>
          <Text>
            You're signed in as{" "}
            {me.data.name === null ? (
              <Text weight="semibold">{me.data.email}</Text>
            ) : (
              <>
                <Text weight="semibold">{me.data.name}</Text> ({me.data.email})
              </>
            )}
            .
          </Text>{" "}
          <Label variant={me.data.isAdmin ? "accent" : "secondary"}>
            {me.data.isAdmin ? "Admin" : "Staff"}
          </Label>
        </p>
      );
    case "signed-out":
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
    case "unavailable":
      return (
        <Banner
          variant="critical"
          title="We couldn't reach the server"
          description="Check your connection, then reload the page. If it keeps happening, tell an admin."
        />
      );
  }
}
