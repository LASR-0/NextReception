import { z } from "zod";

// The HRT client: the four reads the sync needs (decision D7), each with the
// API key as a Bearer token. HRT's key acts as its owner, who must be an HRT
// admin; anyone else gets quietly partial answers, so the client checks for
// the admin's shapes and refuses the rest.
//
// Only the fields the sync uses are kept. HRT sends whole employee rows
// (notes, identifiers and more); zod drops everything not listed here, so
// nothing else reaches our code, logs or database.
//
// Calls run one at a time and stop at the first failure, so a broken run
// doesn't use up the key's daily allowance. Users come first: that's where a
// non-admin key shows itself, before the employee list could come back
// partial.

const id = z.number().int();

const HrtUser = z.object({
  id: z.string(),
  email: z.string(),
  employeeId: id.nullable(),
  managedDepartments: z.array(z.object({ id })),
});
// What HRT gives a key whose owner isn't an admin.
const LimitedUser = z.object({ id: z.string(), employeeId: id.nullable() });

const HrtLocation = z.object({
  id,
  name: z.string(),
  state: z.string(),
  isActive: z.boolean(),
});

const HrtDepartment = z.object({
  id,
  name: z.string(),
  isActive: z.boolean(),
  parentDepartmentId: id.nullable(),
  level: z.number().int().min(0),
  // HRT adds `managers` only for an admin. Its presence is checked before
  // parsing; the managers themselves come from the user list.
});

const HrtEmployee = z.object({
  id,
  legalFirstName: z.string(),
  legalLastName: z.string(),
  preferredFirstName: z.string().nullable(),
  preferredLastName: z.string().nullable(),
  title: z.string(),
  finishDate: z.iso
    .datetime({ offset: true })
    .nullable()
    .transform((value) => (value === null ? null : new Date(value))),
  departmentId: id,
  locationId: id,
  mobile: z.string().nullable(),
  isActive: z.boolean(),
});

export type HrtUser = z.infer<typeof HrtUser>;
export type HrtLocation = z.infer<typeof HrtLocation>;
export type HrtDepartment = z.infer<typeof HrtDepartment>;
export type HrtEmployee = z.infer<typeof HrtEmployee>;

export interface HrtSnapshot {
  users: HrtUser[];
  locations: HrtLocation[];
  departments: HrtDepartment[];
  employees: HrtEmployee[];
}

export type HrtFailure =
  | "refused_key"
  | "not_admin"
  | "rate_limited"
  | "unreachable"
  | "timed_out"
  | "redirected"
  | "http_error"
  | "unexpected_answer";

// A failure with a reason for people (it goes in the audit event and the
// dashboard). Never holds the key or anything HRT sent back.
export class HrtError extends Error {
  readonly reason: HrtFailure;
  readonly path: string;

  constructor(reason: HrtFailure, path: string, message: string) {
    super(message);
    this.name = "HrtError";
    this.reason = reason;
    this.path = path;
  }
}

export interface HrtClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const NOT_ADMIN =
  "HRT gave a non-admin answer: HRT_API_KEY must belong to an HRT admin.";

// The message for a status the sync has no reason of its own for. HRT
// answers a key over its daily limit with an empty 500, not 429 (found on
// 3 Dec 2026), so a 500 also names the limit; other statuses don't.
export function httpErrorMessage(path: string, status: number): string {
  const answered = `HRT answered ${path} with status ${String(status)}.`;
  return status === 500
    ? `${answered} HRT also answers 500 when this key's daily limit is used up, so check that first.`
    : answered;
}

export function createHrtClient({
  baseUrl,
  apiKey,
  timeoutMs = 30_000,
  fetch: fetchFn = fetch,
}: HrtClientOptions) {
  // One GET, giving the parsed JSON or an HrtError for people.
  async function getJson(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        // A redirect means HRT_URL reaches HRT through its sign-in page.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw timedOut(error)
        ? new HrtError(
            "timed_out",
            path,
            `HRT didn't answer ${path} within ${String(timeoutMs / 1000)} seconds.`,
          )
        : new HrtError("unreachable", path, "HRT couldn't be reached.");
    }

    const { status } = response;
    if (status === 401) {
      throw new HrtError(
        "refused_key",
        path,
        "HRT refused the API key. Check HRT_API_KEY.",
      );
    }
    if (status === 403) throw new HrtError("not_admin", path, NOT_ADMIN);
    if (status === 429) {
      throw new HrtError(
        "rate_limited",
        path,
        "HRT's daily limit for this key is used up.",
      );
    }
    if (status >= 300 && status < 400) {
      throw new HrtError(
        "redirected",
        path,
        "HRT redirected the sync, probably to its sign-in page: HRT_URL must be HRT's own address, not one behind Caddy.",
      );
    }
    if (status !== 200) {
      throw new HrtError("http_error", path, httpErrorMessage(path, status));
    }

    try {
      return await response.json();
    } catch (error) {
      if (timedOut(error)) {
        throw new HrtError(
          "timed_out",
          path,
          `HRT didn't finish answering ${path} within ${String(timeoutMs / 1000)} seconds.`,
        );
      }
      throw unexpected(path, "it isn't JSON");
    }
  }

  // Parses an answer, or says where it differs from what the sync expects:
  // the field's position, never its value.
  function parse<T>(path: string, schema: z.ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    if (result.success) return result.data;
    const where = result.error.issues[0]?.path.join(".") ?? "";
    throw unexpected(path, where === "" ? "its shape" : `at ${where}`);
  }

  return {
    async fetchSnapshot(): Promise<HrtSnapshot> {
      const usersBody = await getJson("/api/users");
      if (
        !HrtUser.array().safeParse(usersBody).success &&
        LimitedUser.array().safeParse(usersBody).success
      ) {
        throw new HrtError("not_admin", "/api/users", NOT_ADMIN);
      }
      const users = parse("/api/users", HrtUser.array(), usersBody);

      const locations = parse(
        "/api/locations",
        HrtLocation.array(),
        await getJson("/api/locations"),
      );

      const departmentsBody = await getJson("/api/departments");
      if (
        Array.isArray(departmentsBody) &&
        departmentsBody.some(
          (d) => typeof d === "object" && d !== null && !("managers" in d),
        )
      ) {
        throw new HrtError("not_admin", "/api/departments", NOT_ADMIN);
      }
      const departments = parse(
        "/api/departments",
        HrtDepartment.array(),
        departmentsBody,
      );

      const employees = parse(
        "/api/employees?activeOnly=true",
        HrtEmployee.array(),
        await getJson("/api/employees?activeOnly=true"),
      );

      return { users, locations, departments, employees };
    },
  };
}

export type HrtClient = ReturnType<typeof createHrtClient>;

const timedOut = (error: unknown) =>
  error instanceof DOMException && error.name === "TimeoutError";

const unexpected = (path: string, where: string) =>
  new HrtError(
    "unexpected_answer",
    path,
    `HRT's answer to ${path} isn't what the sync expects (${where}).`,
  );
