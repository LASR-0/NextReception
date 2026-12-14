import type {
  SiteChoice,
  VisitList,
  VisitSummary,
} from "@nextreception/contract";
import { SearchIcon } from "@primer/octicons-react";
import {
  Avatar,
  Banner,
  FormControl,
  Label,
  Link,
  PageHeader,
  SegmentedControl,
  Select,
  Text,
  TextInput,
} from "@primer/react";
import { DataTable, Table } from "@primer/react/experimental";
import { useEffect, useRef, useState } from "react";
import {
  Link as RouterLink,
  Outlet,
  useLocation,
  useSearchParams,
} from "react-router";
import { type ApiResult, fetchVisits } from "./api.js";
import { useFrame } from "./frame-context.js";
import { POLL_MS, useLiveVisits } from "./live-visits.js";
import { type VisitsOutlet, visitLinkId } from "./VisitPanel.js";
import { Empty, Loading, ProblemWith, SignedOut } from "./states.js";
import {
  dayIn,
  formatDate,
  formatMoment,
  formatTime,
  zoneCity,
  zoneName,
} from "./times.js";
import {
  NO_FILTERS,
  type Showing,
  type VisitFilters,
  countsOf,
  filterVisits,
  nameOf,
  statusOf,
  typesOf,
} from "./visit-view.js";
import styles from "./VisitsPage.module.css";

// The Visits page (brief 5, C1): a site's visits on a day, everyone's
// start (D112). The API decides which visits someone sees (D69, D96); the
// page shows the day's counts, filters and the table, in the site's zone.
// Its address names the site and the day (/visits?site=3&date=2026-12-14,
// the day left out for today), so a link opens the same list.
//
// It follows the live updates (C3): a change to a visit at the site shown
// lists the day again, and one to the visit open in the panel fetches it
// again. While the stream is down the page says so and lists the day every
// 30 seconds; when it's back, everything shown is fetched again.

export function VisitsPage() {
  const frame = useFrame();
  const { site } = frame;
  // Bumped to list the day again.
  const [version, setVersion] = useState(0);
  const listAgain = () => {
    setVersion((v) => v + 1);
  };
  // For the panel: how many changes each visit has had, and catch-ups.
  const [changes, setChanges] = useState<Readonly<Record<number, number>>>({});
  const [catchUps, setCatchUps] = useState(0);
  const siteId = useRef(site?.id);
  useEffect(() => {
    siteId.current = site?.id;
  });

  const live = useLiveVisits({
    onVisit: (event) => {
      setChanges((counts) => ({
        ...counts,
        [event.visitId]: (counts[event.visitId] ?? 0) + 1,
      }));
      if (event.siteId === siteId.current) listAgain();
    },
    onCatchUp: () => {
      setCatchUps((n) => n + 1);
      listAgain();
    },
  });
  useEffect(() => {
    if (live !== "down") return;
    const poll = setInterval(listAgain, POLL_MS);
    return () => {
      clearInterval(poll);
    };
  }, [live]);

  const outlet: VisitsOutlet = {
    ...frame,
    visitChanged: listAgain,
    refreshOf: (visitId) => (changes[visitId] ?? 0) + catchUps,
  };
  if (site === null) {
    return (
      <Empty
        title="No sites yet"
        description="Visits show here once an admin has set up a site."
      />
    );
  }
  return (
    <>
      {live === "down" && (
        <Banner
          variant="warning"
          title="Live updates have stopped"
          description="The list is checked every 30 seconds until they're back."
          className={styles.live}
        />
      )}
      {live === "signed-out" && <SignedOut />}
      <SiteVisits site={site} version={version} />
      <Outlet context={outlet} />
    </>
  );
}

const SHOWING: readonly { value: Showing; label: string }[] = [
  { value: "all", label: "All" },
  { value: "on-site", label: "On site" },
  { value: "signed-out", label: "Signed out" },
];

const isDate = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);

function SiteVisits({ site, version }: { site: SiteChoice; version: number }) {
  const [search, setSearch] = useSearchParams();
  const [filters, setFilters] = useState<VisitFilters>(NO_FILTERS);
  const today = dayIn(site.timezone, new Date());
  const asked = search.get("date");
  // A day still to come has no visits: today instead.
  const date = asked !== null && isDate(asked) && asked < today ? asked : today;

  // The address always names the site shown.
  const named = search.get("site");
  useEffect(() => {
    if (named !== String(site.id)) {
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("site", String(site.id));
          return next;
        },
        { replace: true },
      );
    }
  }, [named, site.id, setSearch]);

  const showDay = (day: string) => {
    setSearch((current) => {
      const next = new URLSearchParams(current);
      if (day === today || !isDate(day)) next.delete("date");
      else next.set("date", day);
      return next;
    });
  };

  // The list for the site and day; another's while it loads. Listed again
  // after a change keeps showing the last until the new one comes.
  const key = `${String(site.id)} ${date}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    result: ApiResult<VisitList>;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchVisits(site.id, date, controller.signal).then(
      (result) => {
        // The API out of reach while a list shows (the live updates are
        // likely down too, and say so): the list stays.
        setLoaded((last) =>
          last?.key === key &&
          last.result.state === "ok" &&
          result.state === "unavailable"
            ? last
            : { key, result },
        );
      },
      () => {
        // Aborted: the site or day changed, or the page closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [key, site.id, date, version]);
  const result = loaded?.key === key ? loaded.result : null;
  const visits = result?.state === "ok" ? result.data.visits : null;

  return (
    <div className={styles.page}>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">Visits</PageHeader.Title>
        </PageHeader.TitleArea>
        <PageHeader.Description>
          <Text className={styles.muted}>
            {formatDate(date)} · times in {zoneCity(site.timezone)} time (
            {zoneName(site.timezone, `${date}T12:00:00Z`)})
          </Text>
        </PageHeader.Description>
      </PageHeader>

      {visits !== null && (
        <Counts
          visits={visits}
          date={date}
          isToday={date === today}
          timeZone={site.timezone}
        />
      )}

      <div className={styles.filters}>
        <SegmentedControl aria-label="Show">
          {SHOWING.map(({ value, label }) => (
            <SegmentedControl.Button
              key={value}
              selected={filters.showing === value}
              onClick={() => {
                setFilters({ ...filters, showing: value });
              }}
            >
              {label}
            </SegmentedControl.Button>
          ))}
        </SegmentedControl>
        <FormControl>
          <FormControl.Label>Type</FormControl.Label>
          <Select
            value={filters.type ?? ""}
            onChange={(event) => {
              const type = event.target.value;
              setFilters({ ...filters, type: type === "" ? null : type });
            }}
          >
            <Select.Option value="">All types</Select.Option>
            {typesOf(visits ?? []).map((type) => (
              <Select.Option key={type} value={type}>
                {type}
              </Select.Option>
            ))}
          </Select>
        </FormControl>
        <FormControl>
          <FormControl.Label>Date</FormControl.Label>
          <TextInput
            type="date"
            value={date}
            max={today}
            onChange={(event) => {
              showDay(event.target.value);
            }}
          />
        </FormControl>
        <FormControl className={styles.search}>
          <FormControl.Label>Search this day</FormControl.Label>
          <TextInput
            type="search"
            leadingVisual={SearchIcon}
            placeholder="Name, company or host"
            value={filters.search}
            onChange={(event) => {
              setFilters({ ...filters, search: event.target.value });
            }}
            block
          />
        </FormControl>
      </div>

      {result === null ? (
        <Loading what="visits" />
      ) : visits === null ? (
        <ProblemWith result={result} />
      ) : (
        <VisitTable
          visits={visits}
          filters={filters}
          date={date}
          isToday={date === today}
          timeZone={site.timezone}
        />
      )}
    </div>
  );
}

function Counts({
  visits,
  date,
  isToday,
  timeZone,
}: {
  visits: readonly VisitSummary[];
  date: string;
  isToday: boolean;
  timeZone: string;
}) {
  const counts = countsOf(visits, date, timeZone);
  const shown: readonly [string, number][] = [
    [isToday ? "On site now" : "Still on site", counts.onSite],
    [isToday ? "Signed in today" : "Signed in", counts.signedIn],
    ["Waiting for a host", counts.waiting],
    [isToday ? "Deliveries today" : "Deliveries", counts.deliveries],
  ];
  return (
    <dl className={styles.counts}>
      {shown.map(([label, count]) => (
        <div key={label} className={styles.count}>
          <dt className={styles.muted}>{label}</dt>
          <dd>{count}</dd>
        </div>
      ))}
    </dl>
  );
}

function VisitTable({
  visits,
  filters,
  date,
  isToday,
  timeZone,
}: {
  visits: readonly VisitSummary[];
  filters: VisitFilters;
  date: string;
  isToday: boolean;
  timeZone: string;
}) {
  const { search } = useLocation();
  if (visits.length === 0) {
    return (
      <Empty
        title={isToday ? "No visits yet today" : "No visits on this day"}
        description="Visitors appear here as they sign in at the kiosk."
      />
    );
  }
  const shown = filterVisits(visits, filters);
  if (shown.length === 0) {
    return (
      <Empty
        title="No visits match"
        description="Try another filter, or clear the search."
      />
    );
  }
  // A time on another day than the one shown says which.
  const when = (at: string) =>
    dayIn(timeZone, at) === date
      ? formatTime(at, timeZone)
      : formatMoment(at, timeZone);

  return (
    <Table.Container>
      <Table.Title as="h3" id="visits-shown">
        {shown.length === 1 ? "1 visit" : `${String(shown.length)} visits`}
      </Table.Title>
      <DataTable
        aria-labelledby="visits-shown"
        data={shown}
        columns={[
          {
            id: "visitor",
            header: "Visitor",
            rowHeader: true,
            width: "growCollapse",
            renderCell: (visit) => <Visitor visit={visit} search={search} />,
          },
          { header: "Type", field: "buttonLabel", width: "growCollapse" },
          {
            id: "hereFor",
            header: "Here for",
            width: "growCollapse",
            renderCell: (visit) => <HereFor visit={visit} />,
          },
          {
            id: "status",
            header: "Status",
            width: "auto",
            renderCell: (visit) => {
              const status = statusOf(visit);
              return <Label variant={status.variant}>{status.label}</Label>;
            },
          },
          {
            id: "in",
            header: "In",
            width: "auto",
            renderCell: (visit) => when(visit.signedInAt),
          },
          {
            id: "out",
            header: "Out",
            width: "auto",
            renderCell: (visit) => {
              if (visit.signedOutAt !== null) return when(visit.signedOutAt);
              if (
                visit.status === "SIGNED_IN" &&
                visit.expectedOutAt !== null
              ) {
                return (
                  <Text className={styles.muted}>
                    by {when(visit.expectedOutAt)}
                  </Text>
                );
              }
              return null;
            },
          },
        ]}
      />
    </Table.Container>
  );
}

// The photo, the name (opening the visit's details, keeping the list's
// site and day) and the company. All as text: a visitor typed them.
function Visitor({ visit, search }: { visit: VisitSummary; search: string }) {
  const company =
    visit.visitorCompany ??
    (visit.visitorName !== "" ? visit.courierName : null);
  return (
    <div className={styles.visitor}>
      {visit.hasPhoto ? (
        <Avatar
          square
          size={32}
          src={`/api/visits/${String(visit.id)}/photo`}
          alt=""
        />
      ) : (
        <span className={styles.noPhoto} />
      )}
      <div>
        <Link
          as={RouterLink}
          id={visitLinkId(visit.id)}
          to={`/visits/${String(visit.id)}${search}`}
        >
          {nameOf(visit)}
        </Link>
        {company !== null && <div className={styles.muted}>{company}</div>}
      </div>
    </div>
  );
}

// Who they're here for, and who is looking after them.
function HereFor({ visit }: { visit: VisitSummary }) {
  let claim: string | null = null;
  if (visit.claimedByName !== null) {
    claim = `Claimed by ${visit.claimedByName}`;
  } else if (visit.status === "SIGNED_IN" && visit.anyoneTold) {
    claim = "Not claimed yet";
  }
  return (
    <div>
      <div>{visit.hostName ?? "—"}</div>
      {claim !== null && <div className={styles.muted}>{claim}</div>}
    </div>
  );
}
