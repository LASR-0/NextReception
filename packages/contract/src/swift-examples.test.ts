import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  KioskAnswer,
  KioskReturningVisitor,
  KioskSignIn,
  KioskSignInRequest,
  KioskSignOut,
  KioskSignedInList,
  KioskVisitorLookup,
} from "./index.js";

// The JSON the Swift contract check builds with the generated types (brief
// 3, lead 4): apps/kiosk-ios/ContractCheck/Examples. The Swift side checks
// its own values decode from these files; this checks the API's schemas
// take them, so the two agree on every shape sent.

const example = (file: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../apps/kiosk-ios/ContractCheck/Examples/${file}`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

describe("the Swift client's examples", () => {
  test("a sign-in, with an answer of every kind, is one the API takes as sent", () => {
    const request = example("sign-in-request.json");
    const parsed = KioskSignInRequest.parse(request);
    expect(parsed).toEqual(request);
    // The photo's base64 holds the bytes Check.swift gives it: a JPEG's
    // first four.
    const photo = parsed.answers.find(
      (a) => a.type === "PHOTO" && a.photo.kind === "TAKEN",
    );
    expect(
      photo?.type === "PHOTO" &&
        photo.photo.kind === "TAKEN" &&
        Buffer.from(photo.photo.jpeg, "base64"),
    ).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  });

  test("the sign-in's answer is one the API gives", () => {
    const answer = example("sign-in-response.json");
    expect(KioskSignIn.parse(answer)).toEqual(answer);
  });

  test("the returning-visitor lookup and confirmation are ones the API gives", () => {
    for (const file of [
      "visitor-lookup-response.json",
      "visitor-lookup-not-found.json",
    ]) {
      const lookup = example(file);
      expect(KioskVisitorLookup.parse(lookup)).toEqual(lookup);
    }
    // The API writes dates as toISOString() does, with milliseconds.
    const { visitor } = KioskVisitorLookup.parse(
      example("visitor-lookup-response.json"),
    );
    expect(visitor?.lastVisitAt).toBe(
      new Date(1_794_452_645_678).toISOString(),
    );

    const confirmed = example("returning-visitor-response.json");
    const parsed = KioskReturningVisitor.parse(confirmed);
    expect(parsed).toEqual(confirmed);
    expect(Buffer.from(parsed.visitor?.photo ?? "", "base64")).toEqual(
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    );
  });

  test("the signed-in list and the sign-out's answer are ones the API gives", () => {
    const list = example("signed-in-response.json");
    expect(KioskSignedInList.parse(list)).toEqual(list);
    const signOut = example("sign-out-response.json");
    expect(KioskSignOut.parse(signOut)).toEqual(signOut);
  });
});

// Typed answers and what the API keeps of each (brief 6, K6): KioskCore's
// AnswerCheck runs the same file, so the iPad refuses on the question
// exactly what the API would refuse after sending.
describe("KioskCore's answer cases", () => {
  const { cases } = JSON.parse(
    readFileSync(
      new URL(
        "../../../apps/kiosk-ios/KioskCore/Tests/KioskCoreTests/answer-cases.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    cases: { type: string; typed: string; kept: string | null }[];
  };

  test("cover every typed kind", () => {
    expect(new Set(cases.map((c) => c.type))).toEqual(
      new Set(["FULL_NAME", "COMPANY", "TEXT", "EMAIL", "PHONE", "NUMBER"]),
    );
  });

  test.each(cases)("$type $typed", ({ type, typed, kept }) => {
    const parsed = KioskAnswer.safeParse({
      type,
      fieldId: 1,
      value: type === "NUMBER" ? Number(typed.trim()) : typed,
    });
    expect(parsed.success).toBe(kept !== null);
    if (parsed.success && kept !== null && "value" in parsed.data) {
      expect(String(parsed.data.value)).toBe(kept);
    }
  });
});
