import type {
  HrtSyncStatus,
  SiteChoice,
  SitePeople,
  SitePerson,
} from "@nextreception/contract";
import { SearchIcon } from "@primer/octicons-react";
import {
  Banner,
  Button,
  FormControl,
  Label,
  Link,
  PageHeader,
  Text,
  TextInput,
} from "@primer/react";
import { DataTable, Table } from "@primer/react/experimental";
import { useEffect, useRef, useState } from "react";
import { Outlet, Link as RouterLink, useLocation } from "react-router";
import {
  type ApiResult,
  fetchHrtSync,
  fetchSitePeople,
  startHrtSync,
} from "./api.js";
import { type FrameContext, useFrame } from "./frame-context.js";
import { MenuSelect } from "./MenuSelect.js";
import {
  NO_PEOPLE_FILTERS,
  PEOPLE_SHOWING,
  type PeopleFilters,
  comingAway,
  departmentsOf,
  filterPeople,
  statusOf,
} from "./people-view.js";
import { type PeopleOutlet, personLinkId } from "./PersonPanel.js";
import { useSiteInAddress } from "./site-address.js";
import { Empty, Loading, ProblemWith } from "./states.js";
import { formatWhen, lastSyncLine, startedBy } from "./sync-text.js";
import styles from "./PeoplePage.module.css";

// The People page (brief 5, D2), for admins (D112): a site's people as HRT
// syncs them, with their email, whether they can be told now, and their
// backup; and the HRT sync, with "Sync now". The address names the site
// (/people?site=3); a person's name opens their panel (PersonPanel.tsx) at
// their own address. The table is filtered in the browser: a site has tens
// of people, not thousands (lead 7).

// How often to check on a running sync.
const POLL_MS = 2000;

export function PeoplePage() {
  const frame = useFrame();
  const { site } = frame;
  if (site === null) {
    return (
      <Empty
        title="No sites yet"
        description="People show here once an admin has set up a site, from its location in HRT."
      />
    );
  }
  return <SitePeoplePage frame={frame} site={site} />;
}

interface Notice {
  variant: "info" | "warning" | "critical";
  title: string;
  description?: string;
}

function SitePeoplePage({
  frame,
  site,
}: {
  frame: FrameContext;
  site: SiteChoice;
}) {
  useSiteInAddress(site.id);
  const [sync, setSync] = useState<ApiResult<HrtSyncStatus> | null>(null);
  const [pressing, setPressing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [filters, setFilters] = useState<PeopleFilters>(NO_PEOPLE_FILTERS);
  // Bumped to list the people again.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchHrtSync(controller.signal).then(setSync, () => {
      // Aborted because the page closed: nothing to show.
    });
    return () => {
      controller.abort();
    };
  }, []);

  // While a sync runs, check on it until it finishes; then list the
  // people again, as it may have changed them.
  const running = sync?.state === "ok" && sync.data.running;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) setVersion((v) => v + 1);
    wasRunning.current = running;
    if (!running) return;
    const timer = setInterval(() => {
      void fetchHrtSync().then(setSync);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running]);

  // The site's people; another site's while it loads.
  const [loaded, setLoaded] = useState<{
    siteId: number;
    result: ApiResult<SitePeople>;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchSitePeople(site.id, controller.signal).then(
      (result) => {
        setLoaded({ siteId: site.id, result });
      },
      () => {
        // Aborted: the site changed, or the page closed.
      },
    );
    return () => {
      controller.abort();
    };
  }, [site.id, version]);
  const result = loaded?.siteId === site.id ? loaded.result : null;
  const people = result?.state === "ok" ? result.data : null;
  const outlet: PeopleOutlet = {
    ...frame,
    people,
    personChanged: () => {
      setVersion((v) => v + 1);
      // An away period or a backup changes who can be told.
      frame.warningsChanged();
    },
    version,
  };

  async function syncNow() {
    setPressing(true);
    setNotice(null);
    const started = await startHrtSync();
    setPressing(false);
    switch (started.state) {
      case "ok":
      case "signed-out":
        setSync(started);
        return;
      case "already-running":
        setNotice({ variant: "info", title: "A sync is already running" });
        setSync(await fetchHrtSync());
        return;
      case "refused":
        setNotice({
          variant: "warning",
          title: "Couldn't start the sync",
          description: started.message,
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

  const active = people?.people.filter((p) => p.isActive).length ?? null;
  const description = [
    sync?.state === "ok" ? lastSyncLine(sync.data).replace(/\.$/, "") : null,
    active === null
      ? null
      : `${String(active)} active ${active === 1 ? "person" : "people"} at ${site.displayName}`,
  ]
    .filter((part) => part !== null)
    .join(" · ");

  return (
    <div className={styles.page}>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">People</PageHeader.Title>
        </PageHeader.TitleArea>
        {description !== "" && (
          <PageHeader.Description>
            <Text className={styles.muted}>{description}</Text>
          </PageHeader.Description>
        )}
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
      {sync !== null && <SyncProblem sync={sync} />}

      <div className={styles.filters}>
        <MenuSelect
          label="Status"
          options={PEOPLE_SHOWING}
          value={filters.showing}
          onChange={(showing) => {
            setFilters({ ...filters, showing });
          }}
        />
        <MenuSelect
          label="Department"
          options={[
            { value: "", label: "All departments" },
            ...departmentsOf(people?.people ?? []).map((name) => ({
              value: name,
              label: name,
            })),
          ]}
          value={filters.department ?? ""}
          onChange={(department) => {
            setFilters({
              ...filters,
              department: department === "" ? null : department,
            });
          }}
        />
        <FormControl className={styles.search}>
          <FormControl.Label>Search</FormControl.Label>
          <TextInput
            type="search"
            leadingVisual={SearchIcon}
            placeholder="Name or email"
            value={filters.search}
            onChange={(event) => {
              setFilters({ ...filters, search: event.target.value });
            }}
            block
          />
        </FormControl>
      </div>

      {result === null ? (
        <Loading what="people" />
      ) : people === null ? (
        <ProblemWith result={result} />
      ) : (
        <PeopleTable people={people} filters={filters} site={site} />
      )}
      <Outlet context={outlet} />
    </div>
  );
}

// The sync's own trouble: a last run that failed. A sync that went well is
// in the line under the title.
function SyncProblem({ sync }: { sync: ApiResult<HrtSyncStatus> }) {
  if (sync.state !== "ok") return null;
  const { lastRun, running } = sync.data;
  if (lastRun === null || running || lastRun.succeeded) return null;
  return (
    <Banner
      variant="critical"
      title="The last HRT sync failed"
      description={`${lastRun.summary} ${formatWhen(lastRun.at)}, started by ${startedBy(lastRun.by)}.`}
    />
  );
}

function PeopleTable({
  people,
  filters,
  site,
}: {
  people: SitePeople;
  filters: PeopleFilters;
  site: SiteChoice;
}) {
  const { search } = useLocation();
  if (people.people.length === 0) {
    return (
      <Empty
        title="No one at this site"
        description={`HRT lists nobody at ${site.displayName}'s location. People show here after a sync.`}
      />
    );
  }
  const shown = filterPeople(people.people, filters);
  if (shown.length === 0) {
    return (
      <Empty
        title="No one matches"
        description="Try another filter, or clear the search."
      />
    );
  }
  return (
    <div className={styles.tableScroll}>
      <Table.Container>
        <Table.Title as="h3" id="people-shown">
          {shown.length === 1 ? "1 person" : `${String(shown.length)} people`}
        </Table.Title>
        <DataTable
          aria-labelledby="people-shown"
          data={shown}
          columns={[
            {
              id: "name",
              header: "Name",
              rowHeader: true,
              width: "growCollapse",
              renderCell: (person) => <Name person={person} search={search} />,
            },
            {
              header: "Department",
              field: "departmentName",
              width: "growCollapse",
            },
            {
              id: "status",
              header: "Status",
              width: "auto",
              renderCell: (person) => (
                <Status person={person} today={people.today} />
              ),
            },
            {
              id: "backup",
              header: "Backup",
              width: "growCollapse",
              renderCell: (person) =>
                person.backupName ?? <Text className={styles.muted}>None</Text>,
            },
          ]}
        />
      </Table.Container>
    </div>
  );
}

// The name, opening their panel, and the address emails go to under it.
function Name({ person, search }: { person: SitePerson; search: string }) {
  return (
    <div className={styles.name}>
      <Link
        as={RouterLink}
        id={personLinkId(person.id)}
        to={`/people/${String(person.id)}${search}`}
      >
        {person.name}
      </Link>
      <div className={styles.muted}>{person.email}</div>
    </div>
  );
}

function Status({ person, today }: { person: SitePerson; today: string }) {
  const status = statusOf(person);
  const coming = comingAway(person, today);
  return (
    <div>
      <Label variant={status.variant}>{status.label}</Label>
      {coming !== null && <div className={styles.muted}>{coming}</div>}
    </div>
  );
}
