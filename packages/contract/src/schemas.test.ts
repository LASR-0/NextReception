import { describe, expect, test } from "vitest";
import {
  AddDeviceRequest,
  ANSWER_NUMBER_MAX,
  ANSWER_TEXT_LIMITS,
  DEVICE_NAME_MAX,
  DevicePairingCode,
  ErrorResponse,
  KioskAnswer,
  KioskSignInRequest,
  Me,
  Organisation,
  RenameDeviceRequest,
} from "./index.js";

describe("ErrorResponse", () => {
  test("accepts a known code with a message and request id", () => {
    const body = {
      error: { code: "not_found", message: "Not found", requestId: "r-1" },
    };
    expect(ErrorResponse.parse(body)).toEqual(body);
  });

  test("rejects a code that isn't in the list", () => {
    const body = {
      error: { code: "teapot", message: "No", requestId: "r-1" },
    };
    expect(ErrorResponse.safeParse(body).success).toBe(false);
  });
});

describe("Me", () => {
  const nobody = {
    email: "sam.example@example.org",
    name: null,
    isAdmin: false,
    hasSiteRole: false,
    personId: null,
    siteId: null,
    sites: [],
  };

  test("accepts a person HRT doesn't know, with a null name, person and site", () => {
    expect(Me.parse(nobody)).toEqual(nobody);
  });

  test("accepts a person with their site and the sites to pick from", () => {
    const me = {
      ...nobody,
      name: "Sam Example",
      hasSiteRole: true,
      personId: 7,
      siteId: 2,
      sites: [
        { id: 2, displayName: "Example North", timezone: "Australia/Brisbane" },
        { id: 1, displayName: "Example South", timezone: "Australia/Sydney" },
      ],
    };
    expect(Me.parse(me)).toEqual(me);
  });

  test("rejects an email that isn't one", () => {
    expect(Me.safeParse({ ...nobody, email: "not-an-email" }).success).toBe(
      false,
    );
  });
});

describe("Organisation", () => {
  test("accepts a name with a logo on this server, or none", () => {
    for (const logoUrl of ["/api/organisation/logo?v=abc", null]) {
      const organisation = {
        name: "Example Org",
        logoUrl,
        signOutUrl: null,
        signOutClearsCookies: false,
      };
      expect(Organisation.parse(organisation)).toEqual(organisation);
    }
  });

  test("accepts where Sign out goes, or none", () => {
    for (const signOutUrl of ["https://auth.example.org/logout", "/logout"]) {
      const organisation = {
        name: "Example Org",
        logoUrl: null,
        signOutUrl,
        signOutClearsCookies: true,
      };
      expect(Organisation.parse(organisation)).toEqual(organisation);
    }
  });

  test("reads an older answer without signOutClearsCookies as not clearing", () => {
    expect(
      Organisation.parse({
        name: "Example Org",
        logoUrl: null,
        signOutUrl: null,
      }).signOutClearsCookies,
    ).toBe(false);
  });

  test("rejects a logo on another server", () => {
    const organisation = {
      name: "Example Org",
      logoUrl: "https://elsewhere.example/logo.png",
      signOutUrl: null,
    };
    expect(Organisation.safeParse(organisation).success).toBe(false);
  });

  test("rejects an empty name", () => {
    expect(
      Organisation.safeParse({ name: "", logoUrl: null, signOutUrl: null })
        .success,
    ).toBe(false);
  });
});

describe("AddDeviceRequest and RenameDeviceRequest", () => {
  test("trim the name, and take one up to the limit", () => {
    expect(
      AddDeviceRequest.parse({ siteId: 1, name: "  Front desk " }),
    ).toEqual({ siteId: 1, name: "Front desk" });
    const longest = "a".repeat(DEVICE_NAME_MAX);
    expect(RenameDeviceRequest.parse({ name: longest })).toEqual({
      name: longest,
    });
  });

  test("refuse an empty, long or two-line name, and fields they don't list", () => {
    for (const name of ["", "   ", "a".repeat(DEVICE_NAME_MAX + 1), "a\nb"]) {
      expect(RenameDeviceRequest.safeParse({ name }).success).toBe(false);
    }
    expect(
      RenameDeviceRequest.safeParse({ name: "Front desk", siteId: 2 }).success,
    ).toBe(false);
    expect(AddDeviceRequest.safeParse({ siteId: 0, name: "A" }).success).toBe(
      false,
    );
  });
});

describe("DevicePairingCode", () => {
  test("is six digits, leading zeros kept", () => {
    const code = (pairingCode: string) =>
      DevicePairingCode.shape.pairingCode.safeParse(pairingCode).success;
    expect(code("012345")).toBe(true);
    for (const wrong of ["12345", "1234567", "12345a", " 123456"]) {
      expect(code(wrong)).toBe(false);
    }
  });
});

describe("KioskAnswer", () => {
  const parse = (answer: unknown) => KioskAnswer.safeParse(answer);
  const value = (answer: unknown) => {
    const result = parse(answer);
    return result.success ? (result.data as { value?: unknown }).value : null;
  };

  test("trims typed text and lowercases an email", () => {
    expect(
      value({ type: "FULL_NAME", fieldId: 1, value: "  Sam Example " }),
    ).toBe("Sam Example");
    expect(
      value({ type: "EMAIL", fieldId: 1, value: " Sam@Example.ORG " }),
    ).toBe("sam@example.org");
  });

  test("refuses empty text, text over its type's limit, line breaks and invisible characters", () => {
    for (const answer of [
      { type: "FULL_NAME", fieldId: 1, value: "  " },
      {
        type: "COMPANY",
        fieldId: 1,
        value: "a".repeat(ANSWER_TEXT_LIMITS.COMPANY + 1),
      },
      {
        type: "TEXT",
        fieldId: 1,
        value: "a".repeat(ANSWER_TEXT_LIMITS.TEXT + 1),
      },
      { type: "TEXT", fieldId: 1, value: "two\nlines" },
      { type: "FULL_NAME", fieldId: 1, value: "Sam\u202eelpmaxE" },
      { type: "EMAIL", fieldId: 1, value: "not an email" },
    ]) {
      expect(parse(answer).success).toBe(false);
    }
    expect(
      parse({
        type: "TEXT",
        fieldId: 1,
        value: "a".repeat(ANSWER_TEXT_LIMITS.TEXT),
      }).success,
    ).toBe(true);
  });

  test("takes a phone number as people write one", () => {
    for (const phone of ["0400 000 000", "+61 7 0000 0000", "(07) 0000-0000"]) {
      expect(value({ type: "PHONE", fieldId: 1, value: phone })).toBe(phone);
    }
    for (const phone of [
      "12345",
      "0400 000 000 ext 2",
      "+".repeat(10),
      "1".repeat(16),
    ]) {
      expect(parse({ type: "PHONE", fieldId: 1, value: phone }).success).toBe(
        false,
      );
    }
  });

  test("takes a real calendar date, a yes or no and a number in range", () => {
    expect(value({ type: "DATE", fieldId: 1, value: "2028-02-29" })).toBe(
      "2028-02-29",
    );
    for (const date of [
      "2026-02-29",
      "2026-13-01",
      "26-12-08",
      "2026-12-08T00:00:00Z",
      "1899-12-31",
    ]) {
      expect(parse({ type: "DATE", fieldId: 1, value: date }).success).toBe(
        false,
      );
    }
    expect(value({ type: "YES_NO", fieldId: 1, value: false })).toBe(false);
    expect(parse({ type: "YES_NO", fieldId: 1, value: "no" }).success).toBe(
      false,
    );
    expect(value({ type: "NUMBER", fieldId: 1, value: 2.5 })).toBe(2.5);
    expect(
      parse({ type: "NUMBER", fieldId: 1, value: ANSWER_NUMBER_MAX + 1 })
        .success,
    ).toBe(false);
  });

  test("picks a host as a person or a department, and a courier by id", () => {
    expect(
      parse({ type: "HOST", fieldId: 1, host: { kind: "PERSON", personId: 3 } })
        .success,
    ).toBe(true);
    expect(
      parse({
        type: "HOST",
        fieldId: 1,
        host: { kind: "DEPARTMENT", departmentId: 3 },
      }).success,
    ).toBe(true);
    expect(
      parse({
        type: "HOST",
        fieldId: 1,
        host: { kind: "PERSON", departmentId: 3 },
      }).success,
    ).toBe(false);
    expect(parse({ type: "COURIER", fieldId: 1, courierId: 2 }).success).toBe(
      true,
    );
  });

  test("takes a photo just taken, as a string checked by the API, or the one kept, and refuses fields an answer doesn't list", () => {
    const photo = (pick: unknown) =>
      parse({ type: "PHOTO", fieldId: 1, photo: pick }).success;
    expect(photo({ kind: "TAKEN", jpeg: "/9j/4AAQ" })).toBe(true);
    expect(photo({ kind: "KEPT" })).toBe(true);
    expect(photo({ kind: "KEPT", jpeg: "/9j/4AAQ" })).toBe(false);
    expect(photo({ kind: "TAKEN" })).toBe(false);
    expect(parse({ type: "PHOTO", fieldId: 1, jpeg: "/9j/4AAQ" }).success).toBe(
      false,
    );
    expect(parse({ type: "PHOTO", fieldId: 1 }).success).toBe(false);
    expect(
      parse({ type: "TEXT", fieldId: 1, value: "Hello", extra: 1 }).success,
    ).toBe(false);
  });
});

describe("KioskSignInRequest", () => {
  test("needs a sign-in key such as a UUID", () => {
    const request = (signInKey: string) =>
      KioskSignInRequest.safeParse({ signInKey, buttonId: 1, answers: [] })
        .success;
    expect(request("E621E1F8-C36C-495A-93FC-0C247A3E6E5F")).toBe(true);
    for (const key of ["short", "a".repeat(65), "has spaces in it ok?"]) {
      expect(request(key)).toBe(false);
    }
  });
});
