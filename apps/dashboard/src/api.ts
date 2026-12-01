import { Me, Organisation } from "@nextreception/contract";

// The dashboard's calls to the API, all same-origin under /api. Each answer
// is checked against its contract schema.
//
// Forward auth answers an expired session with a redirect to the SSO login
// page. A fetch that followed it would get that page's HTML, so redirects
// aren't followed: one counts as signed out, and the page reloads to sign
// in again.

export type ApiResult<T> =
  { state: "ok"; data: T } | { state: "signed-out" } | { state: "unavailable" };

// What getJson needs from a schema: zod's safeParse, without the dashboard
// depending on zod itself.
interface Schema<T> {
  safeParse: (
    value: unknown,
  ) => { success: true; data: T } | { success: false };
}

async function getJson<T>(
  path: string,
  schema: Schema<T>,
  signal?: AbortSignal,
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { state: "unavailable" };
  }

  if (response.type === "opaqueredirect" || response.status === 401) {
    return { state: "signed-out" };
  }
  if (!response.ok) return { state: "unavailable" };

  const parsed = schema.safeParse(await response.json().catch(() => null));
  return parsed.success
    ? { state: "ok", data: parsed.data }
    : { state: "unavailable" };
}

export const fetchMe = (signal?: AbortSignal) => getJson("/api/me", Me, signal);

export const fetchOrganisation = (signal?: AbortSignal) =>
  getJson("/api/organisation", Organisation, signal);
