import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { KioskSignIn, KioskSignInRequest } from "./index.js";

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
    expect(KioskSignInRequest.parse(request)).toEqual(request);
  });

  test("the sign-in's answer is one the API gives", () => {
    const answer = example("sign-in-response.json");
    expect(KioskSignIn.parse(answer)).toEqual(answer);
  });
});
