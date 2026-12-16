import { describe, expect, test } from "vitest";
import {
  type KeyboardKeys,
  type KeyboardPage,
  NAME_SEARCH,
  ROW_WIDTH,
  autoShift,
  deleteBack,
  insertText,
  keyboardForField,
  keyboardRows,
  shifted,
} from "./kiosk-keyboard.js";

// Try it's keyboard: its pages, the keyboard each answer opens, and what
// its keys do to a box's text.

const at = (value: string, caret = value.length) => ({
  value,
  start: caret,
  end: caret,
});

describe("the keyboard's pages", () => {
  const pages: KeyboardPage[] = ["letters", "numbers", "symbols"];
  const keySets: KeyboardKeys[] = ["text", "email"];

  test.each(pages.flatMap((page) => keySets.map((keys) => [page, keys])))(
    "every row of %s (%s) is as wide as the others",
    (page, keys) => {
      for (const row of keyboardRows(
        page as KeyboardPage,
        keys as KeyboardKeys,
      )) {
        const width = row.reduce((sum, key) => sum + key.width, 0);
        expect(width).toBeCloseTo(ROW_WIDTH);
      }
    },
  );

  test("the letters are the iPad's, in its order", () => {
    const letters = keyboardRows("letters", "text")
      .flat()
      .flatMap((key) => (key.kind === "char" ? [key.char] : []))
      .join("");
    expect(letters).toBe("qwertyuiopasdfghjklzxcvbnm,.");
  });

  test("an email box's letters have @ and . beside the space bar", () => {
    const bottom = keyboardRows("letters", "email")[3]?.map((key) =>
      key.kind === "char" ? key.char : key.kind,
    );
    expect(bottom).toEqual(["page", "space", "@", ".", "page", "hide"]);
    const plain = keyboardRows("letters", "text")[3]?.map((key) => key.kind);
    expect(plain).toEqual(["page", "space", "page", "hide"]);
  });

  test("each page leads to the others", () => {
    const leads = (page: KeyboardPage) =>
      keyboardRows(page, "text")
        .flat()
        .flatMap((key) => (key.kind === "page" ? [key.to] : []));
    expect(new Set(leads("letters"))).toEqual(new Set(["numbers"]));
    expect(new Set(leads("numbers"))).toEqual(new Set(["symbols", "letters"]));
    expect(new Set(leads("symbols"))).toEqual(new Set(["numbers", "letters"]));
  });

  test("every page can delete, return and hide", () => {
    for (const page of pages) {
      const kinds = keyboardRows(page, "text")
        .flat()
        .map((key) => key.kind);
      expect(kinds).toEqual(
        expect.arrayContaining(["delete", "return", "hide", "space"]),
      );
    }
  });
});

describe("the keyboard each answer opens", () => {
  test("names and companies capitalise each word", () => {
    expect(keyboardForField("FULL_NAME")).toMatchObject({
      keys: "text",
      opensOn: "letters",
      capitals: "words",
      returnKey: "next",
    });
    expect(keyboardForField("COMPANY")?.capitals).toBe("words");
  });

  test("what's written capitalises each sentence", () => {
    expect(keyboardForField("TEXT")?.capitals).toBe("sentences");
  });

  test("an email address has the email keys, and no capitals", () => {
    expect(keyboardForField("EMAIL")).toMatchObject({
      keys: "email",
      capitals: "none",
    });
  });

  test("a phone number and a number open on the numbers", () => {
    expect(keyboardForField("PHONE")?.opensOn).toBe("numbers");
    expect(keyboardForField("NUMBER")?.opensOn).toBe("numbers");
  });

  test("answers that aren't typed open none", () => {
    for (const type of [
      "DATE",
      "YES_NO",
      "CHOICE",
      "HOST",
      "COURIER",
      "PHOTO",
    ] as const) {
      expect(keyboardForField(type)).toBeNull();
    }
  });

  test("a search for a name searches", () => {
    expect(NAME_SEARCH).toMatchObject({
      capitals: "words",
      returnKey: "search",
    });
  });
});

describe("typing", () => {
  test("a key goes in at the caret", () => {
    expect(insertText(at("Sam Exmple", 6), "a")).toEqual(at("Sam Example", 7));
  });

  test("a key takes the place of what's selected", () => {
    expect(
      insertText({ value: "Sam Example", start: 4, end: 11 }, "B"),
    ).toEqual(at("Sam B"));
  });

  test("delete takes the character before the caret", () => {
    expect(deleteBack(at("Sam"))).toEqual(at("Sa"));
    expect(deleteBack(at("Sam", 1))).toEqual(at("am", 0));
  });

  test("delete at the start does nothing", () => {
    expect(deleteBack(at("Sam", 0))).toEqual(at("Sam", 0));
  });

  test("delete takes what's selected", () => {
    expect(deleteBack({ value: "Sam Example", start: 3, end: 11 })).toEqual(
      at("Sam"),
    );
  });

  test("delete takes a whole character drawn from several code points", () => {
    expect(deleteBack(at("Zoë 👍🏽"))).toEqual(at("Zoë "));
    expect(deleteBack(at("Zoé"))).toEqual(at("Zo"));
  });

  test("shift capitalises a letter", () => {
    expect(shifted("q", true)).toBe("Q");
    expect(shifted("q", false)).toBe("q");
  });
});

describe("shift coming on by itself", () => {
  test("at each word, for a name", () => {
    expect(autoShift("", 0, "words")).toBe(true);
    expect(autoShift("Sam ", 4, "words")).toBe(true);
    expect(autoShift("Sam", 3, "words")).toBe(false);
    expect(autoShift("Sam Example", 3, "words")).toBe(false);
    expect(autoShift("Sam Example", 4, "words")).toBe(true);
  });

  test("at each sentence, for what's written", () => {
    expect(autoShift("", 0, "sentences")).toBe(true);
    expect(autoShift("Here early. ", 12, "sentences")).toBe(true);
    expect(autoShift("Here early", 10, "sentences")).toBe(false);
    expect(autoShift("Here ", 5, "sentences")).toBe(false);
    expect(autoShift("Is it? ", 7, "sentences")).toBe(true);
  });

  test("never, for an email address", () => {
    expect(autoShift("", 0, "none")).toBe(false);
  });
});
