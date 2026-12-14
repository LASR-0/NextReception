import {
  SITE_TEXT_LIMITS,
  type Site,
  type UpdateSiteRequest,
} from "@nextreception/contract";
import {
  Button,
  FormControl,
  Link,
  SelectPanel,
  type SelectPanelItemInput,
  TextInput,
} from "@primer/react";
import { useId, useMemo, useState } from "react";
import { Link as RouterLink, useLocation } from "react-router";
import { type SendResult, updateSite } from "./api.js";
import { type KioskOutlet, useKioskSetup } from "./KioskSetupPage.js";
import { MenuSelect } from "./MenuSelect.js";
import { problemAt } from "./problems.js";
import {
  NO_TIME,
  dayTimes,
  filterZones,
  returningDays,
  zoneChoices,
  zoneSource,
} from "./site-settings-view.js";
import { ProblemWith } from "./states.js";
import { zoneName } from "./times.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup's Site settings (brief 5, H2; a tab, Luke 15 Dec): the
// site's name, time zone and reception phone, how long returning visitors
// are remembered, and its times of day: when the working day ends (D79),
// the hosts' reminder (D100) and the end-of-day sign-out (D90). They're
// part of the site's setup, so like the rest of Kiosk setup they take
// effect when published (D59). Each saves as it's changed, a text when you
// leave it, as the home screen's do. No visitor details here (D116): a
// link to the buttons, where each button's questions are.

// The settings this tab changes, as the form holds them: the days as
// typed, and the reception phone as typed, empty for none.
interface Settings {
  displayName: string;
  timezone: string;
  receptionPhone: string;
  returningVisitorDays: string;
  workdayEndsAt: string | null;
  signOutReminderAt: string | null;
  endOfDaySignOut: string;
}
type Field = keyof Settings;
// The settings chosen from a menu, held as the API has them.
type MenuField =
  "timezone" | "workdayEndsAt" | "signOutReminderAt" | "endOfDaySignOut";

const settingsOf = (site: Site): Settings => ({
  displayName: site.displayName,
  timezone: site.timezone,
  receptionPhone: site.receptionPhone ?? "",
  returningVisitorDays: String(site.returningVisitorDays),
  workdayEndsAt: site.workdayEndsAt,
  signOutReminderAt: site.signOutReminderAt,
  endOfDaySignOut: site.endOfDaySignOut,
});

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

export function KioskSettingsPage() {
  const outlet = useKioskSetup();
  // Discard changes the setup under the page: start again from it.
  return <SiteSettings key={outlet.version} outlet={outlet} />;
}

function SiteSettings({ outlet }: { outlet: KioskOutlet }) {
  const { site, siteChanged, saving, sitesChanged } = outlet;
  const { search } = useLocation();
  const [settings, setSettings] = useState<Settings>(() => settingsOf(site));
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [failed, setFailed] = useState<Failed | null>(null);

  const setProblem = (field: Field, problem: string | undefined) => {
    setProblems((current) => ({ ...current, [field]: problem }));
  };

  // Sends one change; a refusal goes against its field. A menu's choice
  // that didn't save goes back to the saved one; a text stays, to be fixed.
  async function send(field: Field, update: UpdateSiteRequest) {
    setFailed(null);
    saving(true);
    try {
      const result = await updateSite(site.id, update);
      if (result.state === "ok") {
        siteChanged(result.data);
        if (field === "displayName" || field === "timezone") sitesChanged();
        const saved = settingsOf(result.data);
        setSettings((current) => ({ ...current, [field]: saved[field] }));
        setProblem(field, undefined);
      } else if (result.state === "refused") {
        if (field !== "displayName" && field !== "receptionPhone") {
          const saved = settingsOf(site);
          setSettings((current) => ({ ...current, [field]: saved[field] }));
        }
        setProblem(field, problemAt(result, field) ?? result.message);
      } else {
        setFailed(result);
      }
    } finally {
      saving(false);
    }
  }

  // A menu's choice: shown at once, then saved.
  function choose<F extends MenuField>(field: F, value: Site[F]) {
    setSettings((current) => ({ ...current, [field]: value }));
    if (value === site[field]) {
      setProblem(field, undefined);
      return;
    }
    const update: UpdateSiteRequest = { [field]: value };
    void send(field, update);
  }

  const type =
    (field: "displayName" | "receptionPhone" | "returningVisitorDays") =>
    (event: { target: { value: string } }) => {
      setSettings((current) => ({ ...current, [field]: event.target.value }));
    };

  // Each text, checked as the API would, saved when you leave it.
  function leaveName() {
    const name = settings.displayName.trim();
    if (name === "") {
      setProblem("displayName", "The site needs a name.");
      return;
    }
    if (name === site.displayName) {
      setProblem("displayName", undefined);
      return;
    }
    void send("displayName", { displayName: name });
  }
  function leavePhone() {
    const phone = settings.receptionPhone.trim();
    const value = phone === "" ? null : phone;
    if (value === site.receptionPhone) {
      setProblem("receptionPhone", undefined);
      return;
    }
    void send("receptionPhone", { receptionPhone: value });
  }
  function leaveDays() {
    const typed = returningDays(settings.returningVisitorDays);
    if ("problem" in typed) {
      setProblem("returningVisitorDays", typed.problem);
      return;
    }
    if (typed.days === site.returningVisitorDays) {
      setProblem("returningVisitorDays", undefined);
      return;
    }
    void send("returningVisitorDays", { returningVisitorDays: typed.days });
  }

  const problem = (field: Field) =>
    problems[field] === undefined ? null : (
      <FormControl.Validation variant="error">
        {problems[field]}
      </FormControl.Validation>
    );
  // A menu's problem, under it: a menu isn't a FormControl's input.
  const choiceProblem = (field: Field) =>
    problems[field] === undefined ? null : (
      <p className={styles.failed} role="alert">
        {problems[field]}
      </p>
    );
  const timeMenu = (
    field: "workdayEndsAt" | "signOutReminderAt",
    label: string,
    none: string,
    caption: string,
  ) => (
    <div className={styles.setting}>
      <MenuSelect
        label={label}
        options={dayTimes(settings[field], none)}
        value={settings[field] ?? NO_TIME}
        onChange={(time) => {
          choose(field, time === NO_TIME ? null : time);
        }}
      />
      <p className={styles.caption}>{caption}</p>
      {choiceProblem(field)}
    </div>
  );

  return (
    <form
      className={styles.settings}
      aria-label="Site settings"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      {failed !== null && <ProblemWith result={failed} />}

      <section className={styles.form} aria-labelledby="site-heading">
        <h3 id="site-heading" className={styles.heading}>
          Site
        </h3>

        <FormControl>
          <FormControl.Label>Site name</FormControl.Label>
          <TextInput
            value={settings.displayName}
            maxLength={SITE_TEXT_LIMITS.displayName}
            onChange={type("displayName")}
            onBlur={leaveName}
            block
          />
          <FormControl.Caption>
            On the iPads and in the dashboard.
          </FormControl.Caption>
          {problem("displayName")}
        </FormControl>

        <div className={styles.setting}>
          <TimeZonePicker
            site={site}
            value={settings.timezone}
            onChoose={(zone) => {
              choose("timezone", zone);
            }}
          />
          <p className={styles.caption}>
            The times on this tab, and the times of the site's visits, are in
            it. {zoneSource(site)}
          </p>
          {choiceProblem("timezone")}
        </div>

        <FormControl>
          <FormControl.Label>Reception phone</FormControl.Label>
          <TextInput
            value={settings.receptionPhone}
            maxLength={SITE_TEXT_LIMITS.receptionPhone}
            onChange={type("receptionPhone")}
            onBlur={leavePhone}
            inputMode="tel"
            autoComplete="off"
          />
          <FormControl.Caption>
            Shown on the iPads when they can't reach the server, so visitors can
            still call reception. Leave it empty for none.
          </FormControl.Caption>
          {problem("receptionPhone")}
        </FormControl>
      </section>

      <section className={styles.form} aria-labelledby="returning-heading">
        <h3 id="returning-heading" className={styles.heading}>
          Returning visitors
        </h3>
        <FormControl>
          <FormControl.Label>Remember visitors for</FormControl.Label>
          <TextInput
            value={settings.returningVisitorDays}
            onChange={type("returningVisitorDays")}
            onBlur={leaveDays}
            inputMode="numeric"
            trailingVisual="days"
            className={styles.days}
          />
          <FormControl.Caption>
            After their last visit, on the buttons that recognise returning
            visitors, so they needn't type their details or take a photo again.
            What's kept to recognise them is deleted after that.
          </FormControl.Caption>
          {problem("returningVisitorDays")}
        </FormControl>
      </section>

      <section className={styles.form} aria-labelledby="day-heading">
        <h3 id="day-heading" className={styles.heading}>
          The end of the day
        </h3>
        {timeMenu(
          "workdayEndsAt",
          "The working day ends at",
          "Not set",
          "Visitors are expected to leave by then, unless their button sets how long a visit lasts. Not set, they're expected to leave when everyone is signed out.",
        )}
        {timeMenu(
          "signOutReminderAt",
          "Remind hosts at",
          "Off",
          "Anyone whose visitor is still signed in is emailed, to sign them out or set when they'll leave. Once a day.",
        )}
        <div className={styles.setting}>
          <MenuSelect
            label="Sign everyone out at"
            options={dayTimes(settings.endOfDaySignOut)}
            value={settings.endOfDaySignOut}
            onChange={(time) => {
              choose("endOfDaySignOut", time);
            }}
          />
          <p className={styles.caption}>
            Visitors still signed in are signed out then, and their visits say
            so.
          </p>
          {choiceProblem("endOfDaySignOut")}
        </div>
      </section>

      <section className={styles.form} aria-labelledby="details-heading">
        <h3 id="details-heading" className={styles.heading}>
          What visitors are asked
        </h3>
        <p className={styles.muted}>
          Each button has its own questions, such as a visitor's company or
          mobile number, and whether it recognises returning visitors. Change
          them in{" "}
          <Link as={RouterLink} to={`/kiosk/buttons${search}`}>
            Buttons
          </Link>
          .
        </p>
      </section>

      <p className={styles.muted}>
        Saved changes take effect when you publish, the times included.
      </p>
    </form>
  );
}

// The time zone: Primer's SelectPanel, as the button editor's pickers,
// with every zone the browser knows, filtered as you type.
function TimeZonePicker({
  site,
  value,
  onChoose,
}: {
  site: Site;
  value: string;
  onChoose: (zone: string) => void;
}) {
  const labelId = useId();
  const buttonId = useId();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const zones = useMemo(() => zoneChoices(site, new Date()), [site]);
  const items = filterZones(zones, filter);
  const selected = zones.find((zone) => zone.id === value);

  return (
    <div className={styles.setting}>
      <span id={labelId} className={styles.label}>
        Time zone
      </span>
      <SelectPanel
        title="Choose a time zone"
        inputLabel="Find a time zone"
        placeholderText="Find a time zone"
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setFilter("");
        }}
        renderAnchor={(props) => (
          <Button
            {...props}
            id={buttonId}
            aria-labelledby={`${labelId} ${buttonId}`}
          >
            {value} ({zoneName(value, new Date())})
          </Button>
        )}
        items={items}
        selected={selected}
        onSelectedChange={(item: SelectPanelItemInput | undefined) => {
          setOpen(false);
          if (typeof item?.id === "string") onChoose(item.id);
        }}
        filterValue={filter}
        onFilterChange={setFilter}
        message={
          items.length === 0
            ? {
                variant: "empty",
                title: "No time zone has that in its name",
                body: "Try a city, such as Brisbane, or a short name, such as AEST.",
              }
            : undefined
        }
      />
    </div>
  );
}
