import type { SiteList, SiteLocation } from "@nextreception/contract";
import {
  Dialog,
  FormControl,
  Label,
  Link,
  PageHeader,
  Radio,
  RadioGroup,
  Text,
  Button,
} from "@primer/react";
import { DataTable, Table } from "@primer/react/experimental";
import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router";
import { type ApiResult, type SendResult, addSite, fetchSites } from "./api.js";
import { useFrame } from "./frame-context.js";
import { Empty, Loading, ProblemWith } from "./states.js";
import { zoneCity, zoneName } from "./times.js";
import styles from "./SitesPage.module.css";

// The Sites page, for admins (Luke, 15 Dec): every site, with the HRT
// location it's for, and Add a site, made from an active HRT location
// that has none yet. A new site starts with the usual settings (D55) and
// no buttons, so adding one opens its Kiosk setup. Deleting a site isn't
// here (Luke, 15 Dec): the runbook gives the API call.
export function SitesPage() {
  const { me, sitesChanged } = useFrame();
  const navigate = useNavigate();
  const [list, setList] = useState<ApiResult<SiteList> | null>(null);
  const [adding, setAdding] = useState(false);
  // The site just added, opened once the header's sites have it: the frame
  // shows the site an address names only if it knows it.
  const [added, setAdded] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchSites(controller.signal).then(setList, () => {
      // Aborted: the page closed.
    });
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (added !== null && me.sites.some((site) => site.id === added)) {
      void navigate(`/kiosk/settings?site=${String(added)}`);
    }
  }, [added, me.sites, navigate]);

  const now = new Date();
  return (
    <div className={styles.page}>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">Sites</PageHeader.Title>
        </PageHeader.TitleArea>
        <PageHeader.Description>
          <Text className={styles.muted}>
            Each site is an HRT location with reception iPads. Its kiosk,
            buttons and settings are in Kiosk setup.
          </Text>
        </PageHeader.Description>
        <PageHeader.Actions>
          <Button
            variant="primary"
            disabled={list?.state !== "ok"}
            onClick={() => {
              setAdding(true);
            }}
          >
            Add a site
          </Button>
        </PageHeader.Actions>
      </PageHeader>

      {list === null ? (
        <Loading what="sites" />
      ) : list.state !== "ok" ? (
        <ProblemWith result={list} />
      ) : list.data.sites.length === 0 ? (
        <Empty
          title="No sites yet"
          description="Add one for an HRT location, then set up its kiosk."
        />
      ) : (
        <Table.Container>
          <Table.Title as="h3" id="sites-shown">
            {list.data.sites.length === 1
              ? "1 site"
              : `${String(list.data.sites.length)} sites`}
          </Table.Title>
          <DataTable
            aria-labelledby="sites-shown"
            data={list.data.sites}
            columns={[
              {
                id: "site",
                header: "Site",
                rowHeader: true,
                width: "growCollapse",
                renderCell: (site) => (
                  <Link as={RouterLink} to={`/kiosk?site=${String(site.id)}`}>
                    {site.displayName}
                  </Link>
                ),
              },
              {
                id: "location",
                header: "HRT location",
                width: "growCollapse",
                renderCell: (site) => (
                  <span className={styles.location}>
                    {locationName(site.location)}
                    {!site.location.isActive && (
                      <Label variant="attention">No longer in HRT</Label>
                    )}
                  </span>
                ),
              },
              {
                id: "zone",
                header: "Time zone",
                width: "auto",
                renderCell: (site) =>
                  `${zoneCity(site.timezone)} (${zoneName(site.timezone, now)})`,
              },
            ]}
          />
        </Table.Container>
      )}
      <p className={styles.muted}>
        Deleting a site isn&rsquo;t in the dashboard: the runbook says how.
      </p>

      {adding && list?.state === "ok" && (
        <AddSite
          locations={list.data.locationsWithoutSite}
          onClose={() => {
            setAdding(false);
          }}
          onAdded={(siteId) => {
            setAdded(siteId);
            sitesChanged();
          }}
        />
      )}
    </div>
  );
}

const locationName = (location: SiteLocation) =>
  `${location.name}, ${location.state}`;

// Picks the HRT location for a new site.
function AddSite({
  locations,
  onClose,
  onAdded,
}: {
  locations: readonly SiteLocation[];
  onClose: () => void;
  onAdded: (siteId: number) => void;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Exclude<
    SendResult<unknown>,
    { state: "ok" }
  > | null>(null);

  async function add(locationId: number) {
    setBusy(true);
    setFailed(null);
    const result = await addSite(locationId);
    if (result.state === "ok") {
      onAdded(result.data.id);
    } else {
      setBusy(false);
      setFailed(result);
    }
  }

  return (
    <Dialog
      title="Add a site"
      onClose={onClose}
      footerButtons={
        locations.length === 0
          ? [{ content: "Close", onClick: onClose }]
          : [
              { content: "Cancel", onClick: onClose, disabled: busy },
              {
                buttonType: "primary",
                content: "Add site",
                disabled: picked === null || busy,
                onClick: () => {
                  if (picked !== null) void add(picked);
                },
              },
            ]
      }
    >
      {locations.length === 0 ? (
        <p className={styles.dialogText}>
          Every active HRT location has a site. A location added in HRT shows
          here after the next sync.
        </p>
      ) : (
        <div className={styles.dialogText}>
          {failed !== null && <ProblemWith result={failed} />}
          <RadioGroup
            name="location"
            onChange={(value) => {
              setPicked(Number(value));
            }}
          >
            <RadioGroup.Label>HRT location</RadioGroup.Label>
            {locations.map((location) => (
              <FormControl key={location.id} disabled={busy}>
                <Radio
                  value={String(location.id)}
                  checked={picked === location.id}
                />
                <FormControl.Label>{locationName(location)}</FormControl.Label>
              </FormControl>
            ))}
            <RadioGroup.Caption>
              The site starts with the location&rsquo;s name and time zone, the
              usual settings and no buttons. Set it up in Kiosk setup, then
              publish it.
            </RadioGroup.Caption>
          </RadioGroup>
        </div>
      )}
    </Dialog>
  );
}
