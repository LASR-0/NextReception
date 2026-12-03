// What the kiosk's Swift client can't be generated from, found in brief 2's
// lead 1 (swift-openapi-generator 1.14.4) and in what zod-to-openapi 9.1.0
// writes. The generator only warns about some of these, or not at all, so the
// contract's tests refuse them instead. Each problem names the rule and where
// it is in the document (a JSON pointer).
//
// - nullable-named-schema: a named schema that is itself nullable. Every use
//   of it becomes optional in Swift, required ones too. Make the property
//   nullable where it's used instead, without naming the schema.
// - nullable-reference: a reference to a named schema, made nullable.
//   `X.nullable()` makes X itself nullable (the rule above) if X is only used
//   that way, and is written as `allOf` with a nullable member if X is also
//   used as it is; `z.union([X, z.null()])` is written as `anyOf` with `null`,
//   which the generator drops with only a warning. Don't name a schema that's
//   used nullable: inline nullable enums and objects work.
// - null-in-union: any other `anyOf` or `oneOf` with `null` in it, dropped by
//   the generator the same way.
// - literal-union: a union of single values, such as 30 | 60 | 120, which the
//   generator turns into a struct of optionals. Write one enum.
// - number-choice: a number enum, or an integer one with a single value.
//   zod's `z.literal([30, 60, 120])` is written as `enum: [30]`, losing the
//   rest. Write `z.number().int().meta({ type: "integer", enum: [...] })`.

export interface SwiftClientProblem {
  rule:
    | "nullable-named-schema"
    | "nullable-reference"
    | "null-in-union"
    | "literal-union"
    | "number-choice";
  at: string;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const types = (schema: Json): unknown[] =>
  Array.isArray(schema.type) ? schema.type : [schema.type];

const allowsNull = (schema: Json): boolean =>
  types(schema).includes("null") ||
  (Array.isArray(schema.enum) && schema.enum.includes(null));

const isSingleValue = (schema: Json): boolean =>
  schema.$ref === undefined &&
  ((Array.isArray(schema.enum) && schema.enum.length === 1) ||
    "const" in schema);

const pointer = (path: string[]): string =>
  `#/${path.map((p) => p.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;

// Checks every schema in the document, wherever it is.
export function swiftClientProblems(document: unknown): SwiftClientProblem[] {
  const problems: SwiftClientProblem[] = [];
  const add = (rule: SwiftClientProblem["rule"], path: string[]) =>
    problems.push({ rule, at: pointer(path) });

  const named =
    isObject(document) && isObject(document.components)
      ? document.components.schemas
      : undefined;
  if (isObject(named)) {
    for (const [name, schema] of Object.entries(named)) {
      if (isObject(schema) && allowsNull(schema)) {
        add("nullable-named-schema", ["components", "schemas", name]);
      }
    }
  }

  function visit(value: unknown, path: string[]): void {
    if (Array.isArray(value)) {
      for (const [i, item] of value.entries())
        visit(item, [...path, String(i)]);
      return;
    }
    if (!isObject(value)) return;

    for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
      const members = value[keyword];
      if (!Array.isArray(members)) continue;
      const schemas = members.filter(isObject);
      const hasReference = schemas.some((m) => m.$ref !== undefined);
      const hasNull = schemas.some(allowsNull);
      if (hasReference && hasNull) add("nullable-reference", path);
      else if (hasNull && keyword !== "allOf") add("null-in-union", path);
      if (
        keyword !== "allOf" &&
        schemas.length > 1 &&
        schemas.every(isSingleValue)
      ) {
        add("literal-union", path);
      }
    }

    if (Array.isArray(value.enum)) {
      const t = types(value);
      if (
        t.includes("number") ||
        (t.includes("integer") && value.enum.length < 2)
      ) {
        add("number-choice", path);
      }
    }

    for (const [key, child] of Object.entries(value)) {
      visit(child, [...path, key]);
    }
  }
  visit(document, []);
  return problems;
}
