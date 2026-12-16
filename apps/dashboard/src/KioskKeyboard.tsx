import {
  type FocusEvent,
  type InputHTMLAttributes,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type Key,
  type KeyboardFor,
  type KeyboardPage,
  type TextState,
  autoShift,
  deleteBack,
  insertText,
  keyboardRows,
  shifted,
} from "./kiosk-keyboard.js";
import styles from "./KioskKeyboard.module.css";

// Try it's keyboard (Luke, 16 Dec): the iPad's, across the bottom of the
// screen while a box is being typed in. Tapping a box brings it up, the
// hide key (or a tap away from the box) puts it away, and its keys type
// into the box at the caret. Its keys don't take the box's focus, so
// typing on your own keyboard works as well.

// The keyboard a box has open, and what its return key does: without
// onReturn, it puts the keyboard away (as a search does, being made as
// it's typed).
export interface OpenKeyboard extends KeyboardFor {
  input: HTMLInputElement;
  onReturn?: (() => void) | undefined;
}

// What a box needs to open the keyboard when it's tapped, and put it away
// when it's left. A touch screen's own keyboard stays away: this one is
// the iPad's.
export function opensKeyboard(
  keyboard: KeyboardFor,
  onKeyboard: (open: OpenKeyboard | null) => void,
  onReturn?: () => void,
): Pick<
  InputHTMLAttributes<HTMLInputElement>,
  "inputMode" | "autoCapitalize" | "spellCheck" | "onFocus" | "onBlur"
> {
  return {
    inputMode: "none",
    autoCapitalize: "off",
    spellCheck: false,
    onFocus: (event: FocusEvent<HTMLInputElement>) => {
      onKeyboard({ ...keyboard, input: event.currentTarget, onReturn });
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      // The window was left, not the box: it's the box's again on return.
      if (document.activeElement === event.currentTarget) return;
      onKeyboard(null);
    },
  };
}

// Held down, delete repeats: after this long, then this often.
const REPEAT_AFTER_MS = 500;
const REPEAT_EVERY_MS = 100;

function textOf(input: HTMLInputElement): TextState {
  const end = input.value.length;
  return {
    value: input.value,
    start: input.selectionStart ?? end,
    end: input.selectionEnd ?? end,
  };
}

// Puts text in the box as typing does. The value is set through the
// input's own setter, past React's, so the box's onChange hears of it.
function putText(input: HTMLInputElement, next: TextState) {
  Reflect.set(HTMLInputElement.prototype, "value", next.value, input);
  input.setSelectionRange(next.start, next.end);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.setSelectionRange(next.start, next.end);
}

export function KioskKeyboard({ open }: { open: OpenKeyboard }) {
  const { input, keys, opensOn, capitals, returnKey, onReturn } = open;
  const [page, setPage] = useState<KeyboardPage>(opensOn);
  const [shift, setShift] = useState(() =>
    autoShift(
      input.value,
      input.selectionStart ?? input.value.length,
      capitals,
    ),
  );
  const [pressed, setPressed] = useState<string | null>(null);
  const repeat = useRef<{ timer: number; interval: number } | null>(null);

  // Shift comes on by itself as the caret reaches a new word or sentence,
  // however it got there.
  useEffect(() => {
    const update = () => {
      setShift(
        autoShift(
          input.value,
          input.selectionStart ?? input.value.length,
          capitals,
        ),
      );
    };
    input.addEventListener("input", update);
    input.addEventListener("keyup", update);
    input.addEventListener("pointerup", update);
    return () => {
      input.removeEventListener("input", update);
      input.removeEventListener("keyup", update);
      input.removeEventListener("pointerup", update);
    };
  }, [input, capitals]);

  const stopRepeat = () => {
    if (repeat.current === null) return;
    clearTimeout(repeat.current.timer);
    clearInterval(repeat.current.interval);
    repeat.current = null;
  };
  useEffect(() => stopRepeat, []);

  const deleteOnce = () => {
    const before = textOf(input);
    const after = deleteBack(before);
    if (after !== before) putText(input, after);
  };

  const press = (key: Key) => {
    switch (key.kind) {
      case "char":
        putText(
          input,
          insertText(
            textOf(input),
            page === "letters" ? shifted(key.char, shift) : key.char,
          ),
        );
        break;
      case "space":
        putText(input, insertText(textOf(input), " "));
        // A space after a number or symbol goes back to the letters, as
        // the iPad does, unless the box is for numbers.
        if (opensOn === "letters") setPage("letters");
        break;
      case "delete":
        deleteOnce();
        break;
      case "return":
        if (onReturn === undefined) input.blur();
        else onReturn();
        break;
      case "shift":
        setShift((on) => !on);
        break;
      case "page":
        setPage(key.to);
        break;
      case "hide":
        input.blur();
        break;
      case "gap":
        break;
    }
  };

  return (
    <div
      className={styles.keyboard}
      role="group"
      aria-label="Keyboard"
      onMouseDown={(event) => {
        // A key leaves the box focused, as the iPad's keys do.
        event.preventDefault();
      }}
    >
      <Rows
        page={page}
        keys={keys}
        shift={shift}
        returnKey={returnKey}
        pressed={pressed}
        live={{
          onDown: (id, key, event) => {
            if (event.button !== 0) return;
            setPressed(id);
            // Delete acts as it's pressed, and again while it's held.
            if (key.kind !== "delete") return;
            deleteOnce();
            stopRepeat();
            repeat.current = {
              timer: window.setTimeout(() => {
                if (repeat.current === null) return;
                repeat.current.interval = window.setInterval(
                  deleteOnce,
                  REPEAT_EVERY_MS,
                );
              }, REPEAT_AFTER_MS),
              interval: 0,
            };
          },
          onUp: () => {
            setPressed(null);
            stopRepeat();
          },
          onClick: (key, detail) => {
            // Delete has acted already, unless it was clicked without a
            // pointer (by a screen reader, say).
            if (key.kind === "delete" && detail !== 0) return;
            press(key);
          },
        }}
      />
    </div>
  );
}

// The keyboard as a picture, for the editor's preview of a question.
export function KeyboardPicture({ keyboard }: { keyboard: KeyboardFor }) {
  return (
    <div
      className={[styles.keyboard, styles.still].join(" ")}
      aria-hidden="true"
    >
      <Rows
        page={keyboard.opensOn}
        keys={keyboard.keys}
        shift={autoShift("", 0, keyboard.capitals)}
        returnKey={keyboard.returnKey}
        pressed={null}
        live={null}
      />
    </div>
  );
}

function Rows({
  page,
  keys,
  shift,
  returnKey,
  pressed,
  live,
}: {
  page: KeyboardPage;
  keys: KeyboardFor["keys"];
  shift: boolean;
  returnKey: KeyboardFor["returnKey"];
  pressed: string | null;
  live: {
    onDown: (id: string, key: Key, event: PointerEvent) => void;
    onUp: () => void;
    onClick: (key: Key, detail: number) => void;
  } | null;
}) {
  return keyboardRows(page, keys).map((row, r) => (
    <div key={`${page}-${String(r)}`} className={styles.row}>
      {row.map((key, k) => {
        const id = `${String(r)}-${String(k)}`;
        const style = { flexGrow: key.width };
        if (key.kind === "gap") {
          return <span key={id} className={styles.gap} style={style} />;
        }
        const look = keyLook(key, page, shift, returnKey);
        const className = [
          styles.key,
          look.function && styles.function,
          key.kind === "return" && returnKey === "search" && styles.go,
        ]
          .filter(Boolean)
          .join(" ");
        if (live === null) {
          return (
            <span key={id} className={className} style={style}>
              {look.face}
            </span>
          );
        }
        return (
          <button
            key={id}
            type="button"
            tabIndex={-1}
            className={className}
            style={style}
            data-pressed={pressed === id ? "true" : undefined}
            aria-label={look.name}
            aria-pressed={key.kind === "shift" ? shift : undefined}
            onPointerDown={(event) => {
              live.onDown(id, key, event);
            }}
            onPointerUp={live.onUp}
            onPointerLeave={live.onUp}
            onPointerCancel={live.onUp}
            onClick={(event) => {
              live.onClick(key, event.detail);
            }}
          >
            {look.face}
          </button>
        );
      })}
    </div>
  ));
}

// What a key shows, what it's called, and whether it's one of the darker
// keys that type nothing.
function keyLook(
  key: Exclude<Key, { kind: "gap" }>,
  page: KeyboardPage,
  shift: boolean,
  returnKey: KeyboardFor["returnKey"],
): { face: ReactNode; name: string | undefined; function: boolean } {
  switch (key.kind) {
    case "char": {
      const char = page === "letters" ? shifted(key.char, shift) : key.char;
      return { face: char, name: undefined, function: false };
    }
    case "space":
      return { face: null, name: "Space", function: false };
    case "delete":
      return { face: <DeleteIcon />, name: "Delete", function: true };
    case "return":
      return { face: returnKey, name: undefined, function: true };
    case "shift":
      return { face: <ShiftIcon on={shift} />, name: "Shift", function: true };
    case "page":
      return { face: key.label, name: undefined, function: true };
    case "hide":
      return {
        face: <HideIcon />,
        name: "Hide keyboard",
        function: true,
      };
  }
}

function ShiftIcon({ on }: { on: boolean }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 3.5 3 12.5h5v8h8v-8h5z"
        fill={on ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg className={styles.icon} viewBox="0 0 28 24" aria-hidden="true">
      <path
        d="M9 4.5h15a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-7-7.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="m13 8.5 7 7m0-7-7 7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function HideIcon() {
  return (
    <svg className={styles.icon} viewBox="0 0 28 28" aria-hidden="true">
      <rect
        x="2"
        y="3"
        width="24"
        height="15"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M6 7.5h2m3 0h2m3 0h2m3 0h0M6 11h2m3 0h2m3 0h2m3 0h0M9 14.5h10"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="m10 21.5 4 3.5 4-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
