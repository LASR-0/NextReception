import type {
  Me,
  Organisation,
  RoutingWarnings,
  SiteChoice,
} from "@nextreception/contract";
import {
  DeviceMobileIcon,
  IdBadgeIcon,
  type Icon,
  LocationIcon,
  MoonIcon,
  PeopleIcon,
  SignOutIcon,
  SunIcon,
  ToolsIcon,
} from "@primer/octicons-react";
import {
  Button,
  Heading,
  IconButton,
  Link,
  LinkButton,
  Spinner,
  Text,
  UnderlineNav,
} from "@primer/react";
import { useCallback, useEffect, useState } from "react";
import {
  Link as RouterLink,
  Outlet,
  useLocation,
  useMatch,
  useSearchParams,
} from "react-router";
import {
  type ApiResult,
  fetchMe,
  fetchOrganisation,
  fetchRoutingWarnings,
  signOut,
} from "./api.js";
import { browser } from "./browser.js";
import {
  onSystemModeChange,
  pickMode,
  pickedMode,
  shownMode,
} from "./colour-mode.js";
import type { FrameContext } from "./frame-context.js";
import styles from "./Frame.module.css";
import { MenuSelect } from "./MenuSelect.js";
import {
  addressedSite,
  rememberSite,
  rememberedSite,
  startingSite,
} from "./site-choice.js";
import { ProblemWith } from "./states.js";
import { WarningsBanner } from "./WarningsBanner.js";

// The dashboard's frame (brief 5, A): a bar across the top, as GitHub's
// (Luke, 15 Dec). Its top row has the organisation's logo and name and the
// product's on the left, and the light and dark toggle, the site picker,
// who is signed in (a link to the You page, D109) and Sign out on the
// right; its bottom row, the menu of the pages they can use (D112), its
// current page underlined on the bar's edge. Then the page for the address
// (routes.tsx). Who is signed in is fetched once here; until that's known,
// or when they're signed out or the API can't be reached, the page says so
// instead.

// The menu: each page's address, its name, its icon and whether it's for
// admins only (D112). The You page is reached from the header.
interface MenuEntry {
  to: string;
  label: string;
  icon: Icon;
  forAdmins: boolean;
}
const MENU: readonly MenuEntry[] = [
  { to: "/visits", label: "Visits", icon: IdBadgeIcon, forAdmins: false },
  { to: "/kiosk", label: "Kiosk setup", icon: ToolsIcon, forAdmins: true },
  { to: "/people", label: "People", icon: PeopleIcon, forAdmins: true },
  {
    to: "/devices",
    label: "Devices",
    icon: DeviceMobileIcon,
    forAdmins: true,
  },
  { to: "/sites", label: "Sites", icon: LocationIcon, forAdmins: true },
];

export function Frame() {
  const [me, setMe] = useState<ApiResult<Me> | "loading">("loading");
  const [organisation, setOrganisation] = useState<Organisation | null>(null);
  const [chosenSite, setChosenSite] = useState(rememberedSite);
  const [search, setSearch] = useSearchParams();

  useEffect(() => {
    const controller = new AbortController();
    const ignoreAbort = () => {
      // Aborted because the component unmounted: nothing to show.
    };
    fetchMe(controller.signal).then(setMe, ignoreAbort);
    fetchOrganisation(controller.signal).then((result) => {
      // Signed out or unavailable: the header shows just the product name,
      // and the middle says what's wrong.
      if (result.state === "ok") setOrganisation(result.data);
    }, ignoreAbort);
    return () => {
      controller.abort();
    };
  }, []);

  // Fetched again when a site's name or time zone changes. What's shown
  // stays if that fails: the page in front of it says what went wrong.
  const [meVersion, setMeVersion] = useState(0);
  useEffect(() => {
    if (meVersion === 0) return;
    const controller = new AbortController();
    fetchMe(controller.signal).then(
      (result) => {
        if (result.state === "ok") setMe(result);
      },
      () => {
        // Aborted: fetched again, or the frame closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [meVersion]);
  const sitesChanged = useCallback(() => {
    setMeVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    if (organisation !== null) {
      document.title = `Reception · ${organisation.name}`;
    }
  }, [organisation]);

  const signedIn = me !== "loading" && me.state === "ok" ? me.data : null;

  // The routing warnings, for admins (brief 5, I1): fetched again on each
  // page, and when a page says what they come from changed. What's shown
  // stays if fetching fails.
  const isAdmin = signedIn?.isAdmin === true;
  const { pathname } = useLocation();
  const [warnings, setWarnings] = useState<RoutingWarnings | null>(null);
  const [warningsVersion, setWarningsVersion] = useState(0);
  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    fetchRoutingWarnings(controller.signal).then(
      (result) => {
        if (result.state === "ok") setWarnings(result.data);
      },
      () => {
        // Aborted: another page opened, or the frame closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [isAdmin, pathname, warningsVersion]);
  const warningsChanged = useCallback(() => {
    setWarningsVersion((v) => v + 1);
  }, []);
  // A page whose address names its site (?site=3, so a link to it opens
  // the same site) shows that one; any other, the picker's. Only admins
  // pick (Luke, 15 Dec): anyone else's pages show their own site, unless a
  // link names another.
  const addressed =
    signedIn === null ? null : addressedSite(signedIn.sites, search);
  const site =
    signedIn === null
      ? null
      : (addressed ??
        startingSite(
          signedIn.sites,
          isAdmin ? chosenSite : null,
          signedIn.siteId,
        ));
  // A site opened from a link becomes the picker's choice.
  const addressedId = addressed?.id ?? null;
  useEffect(() => {
    if (addressedId !== null) {
      rememberSite(addressedId);
      setChosenSite(addressedId);
    }
  }, [addressedId]);
  const chooseSite = (id: number) => {
    rememberSite(id);
    setChosenSite(id);
    if (search.has("site")) {
      setSearch((current) => {
        const next = new URLSearchParams(current);
        next.set("site", String(id));
        return next;
      });
    }
  };
  const signOutUrl = organisation?.signOutUrl ?? null;
  const signOutClears = organisation?.signOutClearsCookies ?? false;
  const menu =
    signedIn === null
      ? []
      : MENU.filter((item) => !item.forAdmins || signedIn.isAdmin);

  return (
    <div className={styles.frame}>
      <header className={styles.bar}>
        <div className={styles.top}>
          <Masthead organisation={organisation} />
          <div className={styles.end}>
            <ColourModeToggle />
            {signedIn !== null && (
              <SitePicker
                sites={isAdmin ? signedIn.sites : []}
                site={site}
                onChoose={chooseSite}
              />
            )}
            {signedIn !== null && <Person me={signedIn} />}
            {signedIn !== null && (signOutUrl !== null || signOutClears) && (
              <SignOut href={signOutUrl} clearsCookies={signOutClears} />
            )}
          </div>
        </div>
        {menu.length > 0 && (
          <UnderlineNav
            aria-label="Menu"
            variant="flush"
            hideIconsBreakpoint="small"
            className={styles.menu}
          >
            {menu.map((item) => (
              <MenuItem key={item.to} item={item} />
            ))}
          </UnderlineNav>
        )}
      </header>
      <main className={styles.page}>
        {signedIn === null ? (
          <NotSignedIn me={me} />
        ) : (
          <>
            <WarningsBanner warnings={isAdmin ? warnings : null} />
            <Outlet
              context={
                {
                  me: signedIn,
                  site,
                  sitesChanged,
                  warnings: isAdmin ? warnings : null,
                  warningsChanged,
                } satisfies FrameContext
              }
            />
          </>
        )}
      </main>
    </div>
  );
}

// A menu entry: a link to its page, marked current on that page and the
// pages under it.
function MenuItem({ item }: { item: MenuEntry }) {
  const current = useMatch({ path: item.to, end: false }) !== null;
  return (
    <UnderlineNav.Item
      as={RouterLink}
      to={item.to}
      leadingVisual={<item.icon />}
      aria-current={current ? "page" : undefined}
    >
      {item.label}
    </UnderlineNav.Item>
  );
}

// The logo, if there is one and it loads, then the organisation's name
// (Luke, 15 Dec), which the logo needs no text alternative beside, then
// the product's.
function Masthead({ organisation }: { organisation: Organisation | null }) {
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <Heading as="h1" variant="small" className={styles.masthead}>
      {organisation !== null && (
        <>
          {organisation.logoUrl !== null && !logoFailed && (
            <img
              className={styles.logo}
              src={organisation.logoUrl}
              alt=""
              onError={() => {
                setLogoFailed(true);
              }}
            />
          )}
          <span>{organisation.name}</span>{" "}
        </>
      )}
      <span className={styles.product}>Reception</span>
    </Heading>
  );
}

// The site the pages show: a choice among the sites given, when there's
// more than one, else just its name.
function SitePicker({
  sites,
  site,
  onChoose,
}: {
  sites: readonly SiteChoice[];
  site: SiteChoice | null;
  onChoose: (id: number) => void;
}) {
  if (site === null) return null;
  if (sites.length <= 1) {
    return <Text className={styles.site}>{site.displayName}</Text>;
  }
  return (
    <MenuSelect
      label="Site"
      labelHidden
      options={sites.map((choice) => ({
        value: String(choice.id),
        label: choice.displayName,
      }))}
      value={String(site.id)}
      onChange={(id) => {
        onChoose(Number(id));
      }}
    />
  );
}

// Light or dark: the other one from what shows, starting from the system's
// (colour-mode.ts). Until one is picked, it follows the system as that
// changes.
function ColourModeToggle() {
  const [mode, setMode] = useState(shownMode);
  useEffect(
    () =>
      onSystemModeChange(() => {
        if (pickedMode() === null) setMode(shownMode());
      }),
    [],
  );
  const other = mode === "dark" ? "light" : "dark";
  return (
    <IconButton
      icon={other === "dark" ? MoonIcon : SunIcon}
      aria-label={`Switch to ${other} mode`}
      variant="invisible"
      onClick={() => {
        pickMode(other);
        setMode(other);
      }}
    />
  );
}

// Who is signed in: a link to the You page.
function Person({ me }: { me: Me }) {
  const current = useMatch("/you") !== null;
  return (
    <Link
      as={RouterLink}
      to="/you"
      aria-current={current ? "page" : undefined}
      className={styles.person}
    >
      {me.name ?? me.email}
    </Link>
  );
}

// Sign out. Signing in and out are the forward-auth service's: where the
// service shares its session cookies with this address, the API clears
// them (SIGN_OUT_COOKIES) and the page goes to the service's sign-out
// address, or back to the start, where the service asks to sign in;
// otherwise it's a link to that address (SIGN_OUT_URL). The frame shows no
// button when the deployment sets neither.
function SignOut({
  href,
  clearsCookies,
}: {
  href: string | null;
  clearsCookies: boolean;
}) {
  const [state, setState] = useState<"ready" | "busy" | "failed">("ready");
  if (!clearsCookies && href !== null) {
    return (
      <LinkButton
        href={href}
        variant="invisible"
        size="small"
        leadingVisual={SignOutIcon}
      >
        Sign out
      </LinkButton>
    );
  }
  return (
    <>
      <Button
        variant="invisible"
        size="small"
        leadingVisual={SignOutIcon}
        loading={state === "busy"}
        onClick={() => {
          setState("busy");
          void signOut().then((result) => {
            // Already signed out is as good.
            if (result.state === "ok" || result.state === "signed-out") {
              browser.go(href ?? "/");
            } else {
              setState("failed");
            }
          });
        }}
      >
        Sign out
      </Button>
      {state === "failed" && (
        <span className={styles.signOutFailed} role="alert">
          Couldn&rsquo;t sign out. Try again.
        </span>
      )}
    </>
  );
}

// The middle of the frame while no page can show: checking who is signed
// in, signed out, or the API out of reach.
function NotSignedIn({ me }: { me: ApiResult<Me> | "loading" }) {
  if (me === "loading") {
    return <Spinner size="medium" srText="Checking who you're signed in as" />;
  }
  return <ProblemWith result={me} />;
}
