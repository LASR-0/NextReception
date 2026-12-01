import { describe, expect, test } from "vitest";
import { buildOpenApiDocument } from "./openapi.js";

describe("the OpenAPI document", () => {
  const doc = buildOpenApiDocument();

  test("is OpenAPI 3.1.0, which swift-openapi-generator supports", () => {
    expect(doc.openapi).toBe("3.1.0");
  });

  test("names each schema as a component", () => {
    expect(Object.keys(doc.components?.schemas ?? {}).sort()).toEqual([
      "ErrorCode",
      "ErrorResponse",
      "Me",
    ]);
  });

  test("describes GET /api/me by reference to the Me schema", () => {
    const getMe = doc.paths?.["/api/me"]?.get;
    expect(getMe?.operationId).toBe("getMe");
    expect(getMe?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/Me" } },
      },
    });
  });

  test("gives every error response the ErrorResponse shape", () => {
    const responses = doc.paths?.["/api/me"]?.get?.responses ?? {};
    for (const status of ["401", "500"]) {
      expect(responses[status]).toMatchObject({
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ErrorResponse" },
          },
        },
      });
    }
  });
});
