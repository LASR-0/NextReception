import type { ErrorDetail } from "@nextreception/contract";
import type { z } from "zod";
import { HttpError } from "./errors.js";

// Reads a request body through its contract schema. A body that breaks the
// schema is refused with 400 `bad_request`: `details` lists every problem as
// a path and a rule, and the message describes the first in plain words.
// Nothing the client sent is echoed back or logged.
//
// Request schemas are `z.strictObject`, so a field the route doesn't take is
// refused rather than silently dropped. A rule of our own (a refinement) names
// itself with `params: { rule: "..." }` and writes its own message (zod's
// `error` option).
//
// Express 5 passes what a handler throws to the error handler, so a route
// just calls `parseBody(Schema, req.body)`.
export function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  body: unknown,
): z.output<Schema> {
  // reportInput tells a missing value from a wrong one; the input itself is
  // only looked at, never returned.
  const result = schema.safeParse(body, { reportInput: true });
  if (result.success) return result.data;

  throw refusal(result.error.issues.flatMap(describe));
}

export interface Problem extends ErrorDetail {
  sentence: string;
}

// A 400 refusing a request for these problems, in parseBody's shape: every
// path and rule in `details`, the first described in the message. Also for
// the rules a route checks against the database.
export function refusal(problems: readonly Problem[]): HttpError {
  const [first] = problems;
  if (first === undefined) return new HttpError("bad_request");
  const more = problems.length - 1;
  const message =
    more === 0
      ? first.sentence
      : `${first.sentence} (And ${String(more)} more ${more === 1 ? "problem" : "problems"}.)`;
  return new HttpError(
    "bad_request",
    message,
    problems.map(({ path, rule }) => ({ path, rule })),
  );
}

// "fields[2].options" from ["fields", 2, "options"].
export function pathText(path: readonly PropertyKey[]): string {
  return path
    .map((key, i) =>
      typeof key === "number"
        ? `[${String(key)}]`
        : `${i === 0 ? "" : "."}${String(key)}`,
    )
    .join("");
}

function describe(issue: z.core.$ZodIssue): Problem[] {
  const path = pathText(issue.path);
  const where = path === "" ? "The request body" : `"${path}"`;
  const problem = (rule: string, sentence: string): Problem[] => [
    { path, rule, sentence },
  ];

  switch (issue.code) {
    case "invalid_type":
      return issue.input === undefined
        ? path === ""
          ? problem("required", "The request needs a JSON body.")
          : problem("required", `${where} is missing.`)
        : problem("wrong_type", `${where} isn't the right kind of value.`);
    case "unrecognized_keys":
      return issue.keys.map((key) => {
        const keyPath = pathText([...issue.path, key]);
        return {
          path: keyPath,
          rule: "unknown_field",
          sentence: `"${keyPath}" isn't something this accepts.`,
        };
      });
    case "too_small": {
      const min = String(issue.minimum);
      if (issue.origin === "string") {
        return problem(
          "too_short",
          `${where} needs at least ${min} ${min === "1" ? "character" : "characters"}.`,
        );
      }
      if (issue.origin === "array" || issue.origin === "set") {
        return problem("too_few", `${where} needs at least ${min}.`);
      }
      return problem("too_small", `${where} must be at least ${min}.`);
    }
    case "too_big": {
      const max = String(issue.maximum);
      if (issue.origin === "string") {
        return problem(
          "too_long",
          `${where} can be at most ${max} ${max === "1" ? "character" : "characters"}.`,
        );
      }
      if (issue.origin === "array" || issue.origin === "set") {
        return problem("too_many", `${where} can have at most ${max}.`);
      }
      return problem("too_large", `${where} must be at most ${max}.`);
    }
    case "invalid_format":
      return problem("wrong_format", `${where} isn't in the right format.`);
    case "invalid_value":
    case "invalid_union":
      return problem(
        "not_allowed",
        `${where} isn't one of the allowed values.`,
      );
    case "custom": {
      const rule: unknown = issue.params?.rule;
      return problem(
        typeof rule === "string" ? rule : "invalid",
        typeof rule === "string" ? issue.message : `${where} isn't valid.`,
      );
    }
    default:
      return problem("invalid", `${where} isn't valid.`);
  }
}
