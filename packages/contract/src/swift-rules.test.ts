import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  ButtonType,
  CourierRouting,
  FieldType,
  HomeLayout,
  HostScope,
  IconPreset,
  integerChoice,
  plainText,
  RecipientRole,
  ThemeMode,
  TimeOfDay,
  TimeZone,
} from "./index.js";
import { buildOpenApiDocument } from "./openapi.js";
import { swiftClientProblems } from "./swift-rules.js";

// Brief 2's lead 1: the forms the kiosk's Swift client can't be generated
// from. Each case is written in zod and put through zod-to-openapi, so the
// rules are checked against what it really writes.

const documentFor = (property: z.ZodType) => {
  const registry = new OpenAPIRegistry();
  registry.registerPath({
    method: "get",
    path: "/example",
    responses: {
      200: {
        description: "An example",
        content: {
          "application/json": {
            schema: z.object({ property }).meta({ id: "Example" }),
          },
        },
      },
    },
  });
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: "3.1.0",
    info: { title: "Example", version: "0.0.0" },
  });
};

const rulesFor = (property: z.ZodType) => [
  ...new Set(swiftClientProblems(documentFor(property)).map((p) => p.rule)),
];

const Scope = z.enum(["PEOPLE", "DEPARTMENTS"]).meta({ id: "Scope" });
const Shape = z.object({ name: z.string() }).meta({ id: "Shape" });

test("the contract's own document breaks none of the rules", () => {
  expect(swiftClientProblems(buildOpenApiDocument())).toEqual([]);
});

describe("refuses", () => {
  test.each<[string, z.ZodType, string[]]>([
    [
      "a named schema that is itself nullable",
      z
        .enum(["PEOPLE", "DEPARTMENTS"])
        .nullable()
        .meta({ id: "NullableScope" }),
      ["nullable-named-schema"],
    ],
    [
      // zod-to-openapi then makes the named schema itself nullable.
      "a named schema only ever used nullable",
      Scope.nullable(),
      ["nullable-named-schema"],
    ],
    [
      // Used both ways, it's written as allOf with a nullable member.
      "a named schema used as it is in one place and nullable in another",
      z.object({ plain: Scope, maybe: Scope.nullable() }),
      ["nullable-reference"],
    ],
    [
      "a named schema in a union with null",
      z.union([Shape, z.null()]),
      ["nullable-reference"],
    ],
    [
      "a union of number literals",
      z.union([z.literal(30), z.literal(60), z.literal(120)]),
      ["literal-union", "number-choice"],
    ],
    [
      "a literal of several numbers, which loses all but the first",
      z.literal([30, 60, 120]),
      ["number-choice"],
    ],
  ])("%s", (_case, property, rules) => {
    expect(rulesFor(property)).toEqual(rules);
  });

  test("a union with null that names no schema", () => {
    const problems = swiftClientProblems({
      components: {
        schemas: {
          Example: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
      },
    });
    expect(problems).toEqual([
      { rule: "null-in-union", at: "#/components/schemas/Example" },
    ]);
  });

  test("naming where the problem is", () => {
    const property = z.object({ plain: Scope, maybe: Scope.nullable() });
    expect(swiftClientProblems(documentFor(property))).toEqual([
      {
        rule: "nullable-reference",
        at: "#/components/schemas/Example/properties/property/properties/maybe",
      },
    ]);
  });
});

describe("accepts", () => {
  test.each<[string, z.ZodType]>([
    ["a named schema, used as it is", Scope],
    ["a nullable enum that isn't named", z.enum(["A", "B"]).nullable()],
    [
      "a nullable object that isn't named",
      z.object({ name: z.string() }).nullable(),
    ],
    ["a nullable string", z.string().nullable()],
    ["a nullable date", z.iso.datetime().nullable()],
    [
      "a number choice written as an integer enum",
      z
        .number()
        .int()
        .meta({ type: "integer", enum: [30, 60, 120] }),
    ],
    [
      "per-type schemas joined by a discriminator (D56)",
      z.discriminatedUnion("type", [
        z
          .object({ type: z.literal("CHECK_IN"), scope: Scope })
          .meta({ id: "CheckIn" }),
        z
          .object({ type: z.literal("CHOICE"), options: z.array(z.string()) })
          .meta({ id: "Choice" }),
      ]),
    ],
    [
      "the shared pieces (B3), the time of day also nullable",
      z.object({
        endOfDaySignOut: TimeOfDay,
        signOutReminderAt: TimeOfDay.nullable(),
        timezone: TimeZone,
        label: plainText({ max: 40 }).min(1),
        notice: plainText({ max: 2000, multiline: true }),
        idleTimeoutSeconds: integerChoice([30, 60, 120]),
        enums: z.object({
          ButtonType,
          CourierRouting,
          FieldType,
          HomeLayout,
          HostScope,
          IconPreset,
          RecipientRole,
          ThemeMode,
        }),
      }),
    ],
  ])("%s", (_case, property) => {
    expect(swiftClientProblems(documentFor(property))).toEqual([]);
  });
});
