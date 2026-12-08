import { describe, expect, test } from "vitest";
import {
  AddDeviceRequest,
  DEVICE_NAME_MAX,
  DevicePairingCode,
  ErrorResponse,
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
  test("accepts a person HRT doesn't know, with a null name", () => {
    const me = { email: "sam.example@example.org", name: null, isAdmin: false };
    expect(Me.parse(me)).toEqual(me);
  });

  test("rejects an email that isn't one", () => {
    const me = { email: "not-an-email", name: "Sam", isAdmin: false };
    expect(Me.safeParse(me).success).toBe(false);
  });
});

describe("Organisation", () => {
  test("accepts a name with a logo on this server, or none", () => {
    for (const logoUrl of ["/api/organisation/logo?v=abc", null]) {
      const organisation = { name: "Example Org", logoUrl };
      expect(Organisation.parse(organisation)).toEqual(organisation);
    }
  });

  test("rejects a logo on another server", () => {
    const organisation = {
      name: "Example Org",
      logoUrl: "https://elsewhere.example/logo.png",
    };
    expect(Organisation.safeParse(organisation).success).toBe(false);
  });

  test("rejects an empty name", () => {
    expect(Organisation.safeParse({ name: "", logoUrl: null }).success).toBe(
      false,
    );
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
