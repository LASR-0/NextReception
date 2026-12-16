import type { FieldType } from "@nextreception/contract";

// Try it's keyboard (Luke, 16 Dec): the iPad's own keyboard, drawn and
// working, so a visitor's taps can be tried as they'll be made. This is
// what it knows, without React: its pages of keys, which a box opens on,
// and what a key does to the box's text. Its keys and their order are
// the iPad's in landscape, without the globe, the microphone and undo.

// The keyboard's pages: the letters, the numbers (".?123") and the rest
// of the symbols ("#+=").
export type KeyboardPage = "letters" | "numbers" | "symbols";

// Which keys the letters page has: an email box's has "@" and "." beside
// the space bar, as the iPad's does.
export type KeyboardKeys = "text" | "email";

// When the shift key comes on by itself: at each word, at each sentence,
// or never.
export type Capitals = "words" | "sentences" | "none";

// The return key's word, as the box asks for it.
export type ReturnKey = "next" | "search";

export interface KeyboardFor {
  keys: KeyboardKeys;
  // The page it opens on: the numbers, for a phone number or a number.
  opensOn: KeyboardPage;
  capitals: Capitals;
  returnKey: ReturnKey;
}

export type Key =
  | { kind: "char"; char: string; width: number }
  | { kind: "space"; width: number }
  | { kind: "delete"; width: number }
  | { kind: "return"; width: number }
  | { kind: "shift"; width: number }
  | { kind: "page"; to: KeyboardPage; label: string; width: number }
  | { kind: "hide"; width: number }
  | { kind: "gap"; width: number };

// Widths are shares of a row: every row adds up to the same.
export const ROW_WIDTH = 11.6;

const chars = (keys: string, width = 1): Key[] =>
  Array.from(keys, (char) => ({ kind: "char", char, width }) as const);

const toPage = (to: KeyboardPage, label: string, width: number): Key => ({
  kind: "page",
  to,
  label,
  width,
});

function bottomRow(page: KeyboardPage, keys: KeyboardKeys): Key[] {
  const other =
    page === "letters"
      ? toPage("numbers", ".?123", 1.6)
      : toPage("letters", "ABC", 1.6);
  const hide: Key = { kind: "hide", width: 1.6 };
  if (page === "letters" && keys === "email") {
    return [other, { kind: "space", width: 4.8 }, ...chars("@."), other, hide];
  }
  return [other, { kind: "space", width: 6.8 }, other, hide];
}

export function keyboardRows(
  page: KeyboardPage,
  keys: KeyboardKeys,
): readonly (readonly Key[])[] {
  const del: Key = { kind: "delete", width: 1.6 };
  const enter = (width: number): Key => ({ kind: "return", width });
  switch (page) {
    case "letters":
      return [
        [...chars("qwertyuiop"), del],
        [{ kind: "gap", width: 0.4 }, ...chars("asdfghjkl"), enter(2.2)],
        [
          { kind: "shift", width: 1.3 },
          ...chars("zxcvbnm,."),
          { kind: "shift", width: 1.3 },
        ],
        bottomRow(page, keys),
      ];
    case "numbers":
      return [
        [...chars("1234567890"), del],
        [...chars('-/:;()$&@"'), enter(1.6)],
        [
          toPage("symbols", "#+=", 1.3),
          ...chars(".,?!'", 1.8),
          toPage("symbols", "#+=", 1.3),
        ],
        bottomRow(page, keys),
      ];
    case "symbols":
      return [
        [...chars("[]{}#%^*+="), del],
        [...chars("_\\|~<>€£¥•"), enter(1.6)],
        [
          toPage("numbers", "123", 1.3),
          ...chars(".,?!'", 1.8),
          toPage("numbers", "123", 1.3),
        ],
        bottomRow(page, keys),
      ];
  }
}

// The keyboard each kind of typed answer opens, as the kiosk asks for it:
// names and companies capitalise each word, the rest of what's written
// each sentence, and an email address nothing.
export function keyboardForField(type: FieldType): KeyboardFor | null {
  const letters = (capitals: Capitals, keys: KeyboardKeys = "text") => ({
    keys,
    opensOn: "letters" as const,
    capitals,
    returnKey: "next" as const,
  });
  switch (type) {
    case "FULL_NAME":
    case "COMPANY":
      return letters("words");
    case "TEXT":
      return letters("sentences");
    case "EMAIL":
      return letters("none", "email");
    case "PHONE":
    case "NUMBER":
      return {
        keys: "text",
        opensOn: "numbers",
        capitals: "none",
        returnKey: "next",
      };
    default:
      return null;
  }
}

// A search for a name: for a host, or the people signed in.
export const NAME_SEARCH: KeyboardFor = {
  keys: "text",
  opensOn: "letters",
  capitals: "words",
  returnKey: "search",
};

// A box's text and what's selected in it (start and end the same: the
// caret), in UTF-16 units, as an input counts them.
export interface TextState {
  value: string;
  start: number;
  end: number;
}

export function insertText(state: TextState, text: string): TextState {
  const value =
    state.value.slice(0, state.start) + text + state.value.slice(state.end);
  const caret = state.start + text.length;
  return { value, start: caret, end: caret };
}

const graphemes = new Intl.Segmenter("en-AU", { granularity: "grapheme" });

// Delete takes what's selected, or else the character before the caret:
// the whole of it, even one drawn from several code points.
export function deleteBack(state: TextState): TextState {
  if (state.start !== state.end) return insertText(state, "");
  if (state.start === 0) return state;
  const before = state.value.slice(0, state.start);
  let last = 0;
  for (const { index } of graphemes.segment(before)) last = index;
  return insertText({ ...state, start: last }, "");
}

// Whether shift comes on by itself with the caret here: at the start of
// a word, or of a sentence, as the box asks.
export function autoShift(
  value: string,
  caret: number,
  capitals: Capitals,
): boolean {
  const before = value.slice(0, caret);
  switch (capitals) {
    case "none":
      return false;
    case "words":
      return before === "" || /\s$/u.test(before);
    case "sentences":
      return before.trim() === "" || /[.!?]\s+$/u.test(before);
  }
}

// A letter as the shift key has it.
export function shifted(char: string, shift: boolean): string {
  return shift ? char.toLocaleUpperCase("en-AU") : char;
}
