import { describe, expect, test } from "vitest";
import { ErrorResponse, Me } from "./index.js";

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
