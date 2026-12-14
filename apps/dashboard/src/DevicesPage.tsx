import type {
  Device,
  DeviceList,
  DevicePairingCode,
  SiteChoice,
} from "@nextreception/contract";
import {
  Button,
  Dialog,
  FormControl,
  Label,
  PageHeader,
  Text,
  TextInput,
} from "@primer/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type ApiResult,
  type SendResult,
  addDevice,
  deleteDevice,
  fetchDevices,
  pairDeviceAgain,
  renameDevice,
  unpairDevice,
} from "./api.js";
import {
  batteryText,
  isLowBattery,
  isOffline,
  lastSeenText,
  offlineText,
  spacedCode,
  statusOf,
  when,
} from "./device-view.js";
import { useFrame } from "./frame-context.js";
import { problemAbove, problemAt } from "./problems.js";
import { useSiteInAddress } from "./site-address.js";
import { Empty, Loading, ProblemWith, Refused } from "./states.js";
import { formatShortDay, zoneCity, zoneName } from "./times.js";
import styles from "./DevicesPage.module.css";

// The Devices page (brief 5, E1), for admins (D112): the reception iPads
// at the site, each with its status (D77), last check-in, battery, app
// version and the offline alert in words (D95); add one and show its
// code; rename, pair again, unpair and delete, each confirmed. The address
// names the site (/devices?site=3). The list is fetched again every 30
// seconds, and every few seconds while a code is shown, to see it paired.

const POLL_MS = 30_000;
const PAIRING_POLL_MS = 5_000;

export function DevicesPage() {
  const { site } = useFrame();
  if (site === null) {
    return (
      <Empty
        title="No sites yet"
        description="Devices are added to a site, once an admin has set one up."
      />
    );
  }
  return <SiteDevicesPage site={site} />;
}

// What's open over the page: adding a device, a code to show, renaming,
// or a change to confirm.
type Open =
  | { kind: "add" }
  | { kind: "code"; pairing: DevicePairingCode }
  | { kind: "rename"; device: Device }
  | { kind: "pair-again" | "unpair" | "delete"; device: Device };

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

function SiteDevicesPage({ site }: { site: SiteChoice }) {
  useSiteInAddress(site.id);
  const [list, setList] = useState<ApiResult<DeviceList> | null>(null);
  // Bumped to fetch the list again after a change.
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState<Open | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);
  const showingCode = open?.kind === "code";

  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      fetchDevices(controller.signal).then(setList, () => {
        // Aborted: the page closed, or the list is being fetched again.
      });
    };
    load();
    const timer = setInterval(load, showingCode ? PAIRING_POLL_MS : POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [version, showingCode]);

  const changed = () => {
    setVersion((v) => v + 1);
  };
  const close = () => {
    setOpen(null);
  };

  // A confirmed change: done, or why not above the list.
  async function change<T>(
    run: () => Promise<SendResult<T>>,
    then?: (data: T) => void,
  ) {
    setFailed(null);
    const result = await run();
    if (result.state === "ok") {
      if (then) then(result.data);
      else close();
      changed();
    } else {
      close();
      setFailed(result);
    }
  }

  const devices =
    list?.state === "ok"
      ? list.data.devices.filter((device) => device.site.id === site.id)
      : null;
  const now = new Date();
  const alertMinutes =
    list?.state === "ok" ? list.data.offlineAlertMinutes : null;

  return (
    <div className={styles.page}>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">Devices</PageHeader.Title>
        </PageHeader.TitleArea>
        <PageHeader.Description>
          <Text className={styles.muted}>
            The reception iPads at {site.displayName}. Each checks in about once
            a minute, even when no one is signing in.
            {alertMinutes !== null &&
              ` If one stops for ${String(alertMinutes)} minutes, one admin alert is emailed for that outage.`}{" "}
            Times in {zoneCity(site.timezone)} time (
            {zoneName(site.timezone, now)}).
          </Text>
        </PageHeader.Description>
        <PageHeader.Actions>
          <Button
            variant="primary"
            onClick={() => {
              setFailed(null);
              setOpen({ kind: "add" });
            }}
          >
            Add device
          </Button>
        </PageHeader.Actions>
      </PageHeader>

      {failed !== null && <ProblemWith result={failed} />}

      {list === null ? (
        <Loading what="devices" />
      ) : devices === null ? (
        <ProblemWith result={list} />
      ) : devices.length === 0 ? (
        <Empty
          title={`No devices at ${site.displayName}`}
          description="Add one, then enter its code in the app on the reception iPad."
        />
      ) : (
        <ul className={styles.devices} aria-label="Devices">
          {devices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              alertMinutes={alertMinutes ?? 0}
              now={now}
              onOpen={(kind) => {
                setFailed(null);
                setOpen({ kind, device });
              }}
            />
          ))}
        </ul>
      )}

      {open?.kind === "add" && (
        <NameDialog
          title={`Add a device at ${site.displayName}`}
          action="Add"
          name=""
          onClose={close}
          onSave={(name) => addDevice(site.id, name)}
          onSaved={(pairing) => {
            setOpen({ kind: "code", pairing });
            changed();
          }}
        />
      )}
      {open?.kind === "rename" && (
        <NameDialog
          title={`Rename ${open.device.name}`}
          action="Save"
          name={open.device.name}
          onClose={close}
          onSave={(name) => renameDevice(open.device.id, name)}
          onSaved={() => {
            close();
            changed();
          }}
        />
      )}
      {open?.kind === "code" && (
        <CodeDialog
          pairing={open.pairing}
          paired={pairedSince(open.pairing, devices)}
          onClose={close}
        />
      )}
      {open?.kind === "pair-again" && (
        <Confirm
          title={`Pair ${open.device.name} again?`}
          action="Pair again"
          onClose={close}
          onConfirm={() =>
            change(
              () => pairDeviceAgain(open.device.id),
              (pairing) => {
                setOpen({ kind: "code", pairing });
              },
            )
          }
        >
          {open.device.pairing === "PAIRED"
            ? "Its iPad stops working at once, until it's paired with the new code."
            : "It gets a new code. Any code it was waiting on stops working."}
        </Confirm>
      )}
      {open?.kind === "unpair" && (
        <Confirm
          title={`Unpair ${open.device.name}?`}
          action="Unpair"
          danger
          onClose={close}
          onConfirm={() => change(() => unpairDevice(open.device.id))}
        >
          {open.device.pairing === "PAIRED"
            ? "Its iPad stops working at once. The device stays here, to be paired again."
            : "Its code stops working. The device stays here, to be paired again."}
        </Confirm>
      )}
      {open?.kind === "delete" && (
        <Confirm
          title={`Delete ${open.device.name}?`}
          action="Delete"
          danger
          onClose={close}
          onConfirm={() => change(() => deleteDevice(open.device.id))}
        >
          {open.device.pairing === "PAIRED" &&
            "Its iPad stops working at once. "}
          It goes from this list for good. A device a visitor has signed in on
          can't be deleted: unpair it instead.
        </Confirm>
      )}
    </div>
  );
}

function DeviceCard({
  device,
  alertMinutes,
  now,
  onOpen,
}: {
  device: Device;
  alertMinutes: number;
  now: Date;
  onOpen: (kind: "rename" | "pair-again" | "unpair" | "delete") => void;
}) {
  const status = statusOf(device);
  const zone = device.site.timezone;
  const battery = batteryText(device);
  const offline = offlineText(device, alertMinutes, now);
  const headingId = `device-${String(device.id)}`;
  return (
    <li
      className={isOffline(device) ? styles.offline : styles.device}
      aria-labelledby={headingId}
    >
      <div className={styles.top}>
        <h3 id={headingId} className={styles.name}>
          {device.name}
        </h3>
        <Label variant={status.variant}>{status.label}</Label>
      </div>

      <dl className={styles.facts}>
        {device.pairing === "CODE_WAITING" &&
          device.pairingExpiresAt !== null && (
            <Fact term="Code expires">
              {when(device.pairingExpiresAt, zone, now)}
            </Fact>
          )}
        {device.lastSeenAt !== null && (
          <Fact term="Last check-in">
            {lastSeenText(device.lastSeenAt, zone, now)}
          </Fact>
        )}
        {device.lastSeenAt !== null && (
          <Fact term="Battery">
            {battery === null ? (
              <span className={styles.muted}>Not known</span>
            ) : (
              <span className={isLowBattery(device) ? styles.low : undefined}>
                {battery}
              </span>
            )}
          </Fact>
        )}
        {device.appVersion !== null && (
          <Fact term="App version">{device.appVersion}</Fact>
        )}
        {device.pairedAt !== null && (
          <Fact term="Paired">{formatShortDay(device.pairedAt, zone)}</Fact>
        )}
      </dl>

      {device.pairing === "CODE_WAITING" && (
        <p className={styles.muted}>Lost the code? Pair again for a new one.</p>
      )}
      {device.pairing === "UNPAIRED" && (
        <p className={styles.muted}>Pair it again to use it.</p>
      )}
      {offline !== null && (
        <p className={styles.alert} role="note">
          {offline}
        </p>
      )}

      <div className={styles.buttons}>
        <Button
          size="small"
          onClick={() => {
            onOpen("rename");
          }}
        >
          Rename
        </Button>
        <Button
          size="small"
          onClick={() => {
            onOpen("pair-again");
          }}
        >
          Pair again
        </Button>
        {device.pairing !== "UNPAIRED" && (
          <Button
            size="small"
            onClick={() => {
              onOpen("unpair");
            }}
          >
            Unpair
          </Button>
        )}
        <Button
          size="small"
          variant="danger"
          onClick={() => {
            onOpen("delete");
          }}
        >
          Delete
        </Button>
      </div>
    </li>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className={styles.muted}>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// A device's name, to add one or rename it; the API's refusal against the
// field.
function NameDialog<T>({
  title,
  action,
  name: first,
  onClose,
  onSave,
  onSaved,
}: {
  title: string;
  action: string;
  name: string;
  onClose: () => void;
  onSave: (name: string) => Promise<SendResult<T>>;
  onSaved: (saved: T) => void;
}) {
  const [name, setName] = useState(first);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [blank, setBlank] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const refusal = failed?.state === "refused" ? failed : null;
  const problem = blank ? "Enter a name." : problemAt(refusal, "name");
  const above = problemAbove(refusal, ["name"]);

  async function save() {
    setFailed(null);
    setBlank(name.trim() === "");
    if (name.trim() === "") {
      field.current?.focus();
      return;
    }
    setBusy(true);
    const result = await onSave(name);
    setBusy(false);
    if (result.state === "ok") onSaved(result.data);
    else setFailed(result);
  }

  return (
    <Dialog
      title={title}
      onClose={onClose}
      initialFocusRef={field}
      footerButtons={[
        { content: "Cancel", onClick: onClose, disabled: busy },
        {
          buttonType: "primary",
          content: action,
          disabled: busy,
          onClick: () => {
            void save();
          },
        },
      ]}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {failed !== null && failed.state !== "refused" && (
          <ProblemWith result={failed} />
        )}
        {above !== null && <Refused message={above} />}
        <FormControl>
          <FormControl.Label>Name</FormControl.Label>
          <FormControl.Caption>
            What admins call it, such as "Front desk".
          </FormControl.Caption>
          <TextInput
            ref={field}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
            block
          />
          {problem !== null && (
            <FormControl.Validation variant="error">
              {problem}
            </FormControl.Validation>
          )}
        </FormControl>
      </form>
    </Dialog>
  );
}

// Whether an iPad has paired with the code: the device is paired, and
// not as it was when the code was made (a list fetched before pairing
// again still has the old pairing).
function pairedSince(
  pairing: DevicePairingCode,
  devices: Device[] | null,
): boolean {
  const now = devices?.find((d) => d.id === pairing.device.id);
  return now?.pairing === "PAIRED" && now.pairedAt !== pairing.device.pairedAt;
}

// A new code, shown this once (only its hash is kept), until the iPad
// pairs with it.
function CodeDialog({
  pairing,
  paired,
  onClose,
}: {
  pairing: DevicePairingCode;
  paired: boolean;
  onClose: () => void;
}) {
  const { device } = pairing;
  return (
    <Dialog
      title={`Pair ${device.name}`}
      onClose={onClose}
      footerButtons={[
        { buttonType: "primary", content: "Done", onClick: onClose },
      ]}
    >
      {paired ? (
        <p className={styles.paired} role="status">
          Paired. It's ready to use.
        </p>
      ) : (
        <div className={styles.form}>
          <p>
            On the iPad at {device.site.displayName}, open the sign-in app and
            enter this code. It works once, until{" "}
            {when(pairing.pairingExpiresAt, device.site.timezone, new Date())}.
          </p>
          <p className={styles.code} aria-label={`Code ${pairing.pairingCode}`}>
            {spacedCode(pairing.pairingCode)}
          </p>
        </div>
      )}
    </Dialog>
  );
}

function Confirm({
  title,
  action,
  danger = false,
  onClose,
  onConfirm,
  children,
}: {
  title: string;
  action: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footerButtons={[
        { content: "Cancel", onClick: onClose, disabled: busy },
        {
          buttonType: danger ? "danger" : "primary",
          content: action,
          disabled: busy,
          onClick: () => {
            setBusy(true);
            void onConfirm();
          },
        },
      ]}
    >
      {children}
    </Dialog>
  );
}
