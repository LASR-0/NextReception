import { CalendarIcon } from "@primer/octicons-react";
import { AnchoredOverlay, Button } from "@primer/react";
import { useId, useState } from "react";
import { DayPicker, TZDate } from "react-day-picker";
import { enAU } from "react-day-picker/locale";
import "react-day-picker/style.css";
import styles from "./pickers.module.css";
import { dayIn, formatDay } from "./times.js";

// A day, picked from a calendar (brief 5, C4; Luke, 14 Dec):
// react-day-picker in Primer's AnchoredOverlay, in Primer's colours, in
// place of the browser's own date field. Days are the site's (its zone),
// weeks start on Monday, and no day before `min` or after `max` can be
// picked; a Today button picks `today`. Values are YYYY-MM-DD, as the
// pages' addresses and the API have them.

// Noon on a day in a zone, so the calendar shows that day whatever the
// browser's own zone.
const noonOn = (day: string, timeZone: string) => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new TZDate(year, month - 1, date, 12, timeZone);
};

export function DatePicker({
  label,
  value,
  min,
  max,
  today,
  timeZone,
  onChange,
}: {
  label: string;
  value: string;
  min?: string;
  max: string;
  // Today in the zone, which the Today button picks.
  today: string;
  timeZone: string;
  onChange: (day: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const buttonId = useId();
  const selected = noonOn(value, timeZone);
  const last = noonOn(max, timeZone);
  const first = min === undefined ? undefined : noonOn(min, timeZone);
  const pick = (day: string) => {
    setOpen(false);
    onChange(day);
  };

  return (
    <div className={styles.field}>
      <div className={styles.label} id={labelId}>
        {label}
      </div>
      <AnchoredOverlay
        open={open}
        onOpen={() => {
          setOpen(true);
        }}
        onClose={() => {
          setOpen(false);
        }}
        renderAnchor={(props) => (
          <Button
            {...props}
            id={buttonId}
            aria-labelledby={`${labelId} ${buttonId}`}
            leadingVisual={CalendarIcon}
          >
            {formatDay(selected, timeZone)}
          </Button>
        )}
        focusZoneSettings={{ disabled: true }}
        overlayProps={{ role: "dialog", "aria-labelledby": labelId }}
      >
        <div className={styles.calendar}>
          <DayPicker
            mode="single"
            required
            timeZone={timeZone}
            locale={enAU}
            weekStartsOn={1}
            selected={selected}
            defaultMonth={selected}
            startMonth={first}
            endMonth={last}
            disabled={
              first === undefined
                ? { after: last }
                : [{ before: first }, { after: last }]
            }
            autoFocus
            onSelect={(day) => {
              pick(dayIn(timeZone, day));
            }}
          />
          {value !== today && (
            <Button
              size="small"
              onClick={() => {
                pick(today);
              }}
            >
              Today
            </Button>
          )}
        </div>
      </AnchoredOverlay>
    </div>
  );
}
