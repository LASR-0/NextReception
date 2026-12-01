import { Me } from "@nextreception/contract";

// The dashboard's calls to the API, all same-origin under /api.
//
// Forward auth answers an expired session with a redirect to the SSO login
// page. A fetch that followed it would get that page's HTML, so redirects
// aren't followed: one counts as signed out, and the page reloads to sign
// in again.

export type MeResult =
  | { state: "signed-in"; me: Me }
  | { state: "signed-out" }
  | { state: "unavailable" };

export async function fetchMe(signal?: AbortSignal): Promise<MeResult> {
  let response: Response;
  try {
    response = await fetch("/api/me", {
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

  const parsed = Me.safeParse(await response.json().catch(() => null));
  return parsed.success
    ? { state: "signed-in", me: parsed.data }
    : { state: "unavailable" };
}
