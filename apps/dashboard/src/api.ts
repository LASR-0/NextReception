import {
  AwayStatus,
  BackupStatus,
  Button,
  type ButtonInput,
  ButtonList,
  Device,
  DeviceList,
  DevicePairingCode,
  EmailChain,
  type ErrorCode,
  RoutingWarnings,
  type ErrorDetail,
  ErrorResponse,
  HrtSyncStatus,
  IMAGE_LIMITS,
  IMAGE_TYPES,
  type ImageKind,
  KioskConfig,
  KioskHostSearch,
  Me,
  Organisation,
  PeopleSearchResult,
  PersonEmail,
  Site,
  SiteDepartment,
  SiteList,
  SiteDepartmentList,
  SitePeople,
  type UpdateSiteRequest,
  UploadedImage,
  VisitClaim,
  VisitDetail,
  VisitList,
  VisitSignOut,
} from "@nextreception/contract";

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

// What a page addressed to one thing (a visit) shows when the API has no
// such thing, or none the person may see.
export interface NotFound {
  state: "not-found";
}

async function getJson<T>(
  path: string,
  schema: Schema<T>,
  signal?: AbortSignal,
): Promise<ApiResult<T>> {
  const result = await getJsonOrNotFound(path, schema, signal);
  return result.state === "not-found" ? { state: "unavailable" } : result;
}

async function getJsonOrNotFound<T>(
  path: string,
  schema: Schema<T>,
  signal?: AbortSignal,
): Promise<ApiResult<T> | NotFound> {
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
  if (response.status === 404) return { state: "not-found" };
  if (!response.ok) return { state: "unavailable" };

  const parsed = schema.safeParse(await response.json().catch(() => null));
  return parsed.success
    ? { state: "ok", data: parsed.data }
    : { state: "unavailable" };
}

export const fetchMe = (signal?: AbortSignal) => getJson("/api/me", Me, signal);

export const fetchOrganisation = (signal?: AbortSignal) =>
  getJson("/api/organisation", Organisation, signal);

// A site's visits on a day (YYYY-MM-DD in its zone), or today there.
export function fetchVisits(
  siteId: number,
  date: string | null,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ siteId: String(siteId) });
  if (date !== null) query.set("date", date);
  return getJson(`/api/visits?${query.toString()}`, VisitList, signal);
}

// One visit, with its answers and who was told.
export const fetchVisit = (id: number, signal?: AbortSignal) =>
  getJsonOrNotFound(`/api/visits/${String(id)}`, VisitDetail, signal);

// A visit's actions (D69, D96): the API decides who may.
export const claimVisit = (id: number) =>
  send("POST", `/api/visits/${String(id)}/claim`, VisitClaim);

export const signOutVisit = (id: number) =>
  send("POST", `/api/visits/${String(id)}/sign-out`, VisitSignOut);

// When the visitor will leave: a time of day today in the site's zone.
export const setVisitWindow = (id: number, until: string) =>
  send("PATCH", `/api/visits/${String(id)}/window`, VisitDetail, { until });

// Where emails would reach nobody now (admins), worked out from what's
// published (brief 4, C3), for the warnings (brief 5, I1).
export const fetchRoutingWarnings = (signal?: AbortSignal) =>
  getJson("/api/routing-warnings", RoutingWarnings, signal);

// A site's people, for the People page (admins).
export const fetchSitePeople = (siteId: number, signal?: AbortSignal) =>
  getJson(`/api/sites/${String(siteId)}/people`, SitePeople, signal);

// A site's departments with their HRT managers (admins), for picking a
// department's managers to tell.
export const fetchSiteDepartments = (siteId: number, signal?: AbortSignal) =>
  getJson(
    `/api/sites/${String(siteId)}/departments`,
    SiteDepartmentList,
    signal,
  );

// Hides a department on a site's kiosk, or shows it again (admins): saved
// to the site's setup, and on the iPads once it's published.
export const setDepartmentHidden = (
  siteId: number,
  departmentId: number,
  hidden: boolean,
) =>
  send(
    "POST",
    `/api/sites/${String(siteId)}/departments/${String(departmentId)}/${hidden ? "hide" : "show"}`,
    SiteDepartment,
  );

// Who gets someone's emails now, down their backup chain.
export const fetchChain = (personId: number, signal?: AbortSignal) =>
  getJsonOrNotFound(
    `/api/people/${String(personId)}/chain`,
    EmailChain,
    signal,
  );

// People to choose from, by words in their name; the site's own first.
export function searchPeople(query: string, siteId: number) {
  const search = new URLSearchParams({ query, siteId: String(siteId) });
  return getJson(`/api/people?${search.toString()}`, PeopleSearchResult);
}

// Someone's email override, away period and backup (brief 4, G1 to G3),
// for admins.
const personPath = (personId: number, part: string) =>
  `/api/people/${String(personId)}/${part}`;

export const setEmailOverride = (personId: number, emailOverride: string) =>
  send("PUT", personPath(personId, "email"), PersonEmail, { emailOverride });

export const clearEmailOverride = (personId: number) =>
  send("DELETE", personPath(personId, "email"), PersonEmail);

export const setAway = (personId: number, firstDay: string, lastDay: string) =>
  send("PUT", personPath(personId, "away"), AwayStatus, { firstDay, lastDay });

export const endAway = (personId: number) =>
  send("DELETE", personPath(personId, "away"), AwayStatus);

export const setBackup = (personId: number, backupPersonId: number) =>
  send("PUT", personPath(personId, "backup"), BackupStatus, { backupPersonId });

export const removeBackup = (personId: number) =>
  send("DELETE", personPath(personId, "backup"), BackupStatus);

// Your own away period, backup and who gets your emails (the You page,
// D109), for anyone HRT has.
export const fetchMyChain = (signal?: AbortSignal) =>
  getJson("/api/me/chain", EmailChain, signal);

export const fetchMyAway = (signal?: AbortSignal) =>
  getJson("/api/me/away", AwayStatus, signal);

export const fetchMyBackup = (signal?: AbortSignal) =>
  getJson("/api/me/backup", BackupStatus, signal);

export const setMyAway = (firstDay: string, lastDay: string) =>
  send("PUT", "/api/me/away", AwayStatus, { firstDay, lastDay });

export const endMyAway = () => send("DELETE", "/api/me/away", AwayStatus);

export const setMyBackup = (backupPersonId: number) =>
  send("PUT", "/api/me/backup", BackupStatus, { backupPersonId });

export const removeMyBackup = () =>
  send("DELETE", "/api/me/backup", BackupStatus);

// People who could be your backup (D117): active, never yourself.
export const searchMyBackupChoices = (query: string) =>
  getJson(
    `/api/me/backup-choices?${new URLSearchParams({ query }).toString()}`,
    PeopleSearchResult,
  );

// A site's settings and whether its setup is published (D59), for admins.
// A change saves to the setup the kiosk doesn't show until it's published.
// Every site, and the HRT locations a new one can be made from (admins).
export const fetchSites = (signal?: AbortSignal) =>
  getJson("/api/sites", SiteList, signal);

// A new site for an HRT location, with the usual settings (D55).
export const addSite = (locationId: number) =>
  send("POST", "/api/sites", Site, { locationId });

export const fetchSite = (siteId: number, signal?: AbortSignal) =>
  getJson(`/api/sites/${String(siteId)}`, Site, signal);

export const updateSite = (siteId: number, update: UpdateSiteRequest) =>
  send("PATCH", `/api/sites/${String(siteId)}`, Site, update);

export const publishSite = (siteId: number) =>
  send("POST", `/api/sites/${String(siteId)}/publish`, Site);

// Back to what was last published; refused if it never was.
export const discardSiteChanges = (siteId: number) =>
  send("POST", `/api/sites/${String(siteId)}/discard`, Site);

// The kiosk's configuration from the setup as it is now, unpublished
// changes and all: what the previews draw.
export const fetchKioskPreview = (siteId: number, signal?: AbortSignal) =>
  getJson(`/api/sites/${String(siteId)}/kiosk-config`, KioskConfig, signal);

// "Who are you here to see?" as the site's kiosk answers it, from its setup
// as it is now, for Kiosk setup's Try it. The search goes in the body, as
// the kiosk sends it.
export const searchKioskHosts = (
  siteId: number,
  buttonId: number,
  query: string,
) =>
  send("POST", `/api/sites/${String(siteId)}/hosts/search`, KioskHostSearch, {
    buttonId,
    query,
  });

// A site's buttons in kiosk order, on the kiosk or not (brief 2, D2), for
// admins. Changes save to the setup, like the site's settings.
export const fetchButtons = (siteId: number, signal?: AbortSignal) =>
  getJson(`/api/sites/${String(siteId)}/buttons`, ButtonList, signal);

// Every one of the site's buttons, in their new order.
export const reorderButtons = (siteId: number, buttonIds: number[]) =>
  send("PUT", `/api/sites/${String(siteId)}/buttons/order`, ButtonList, {
    buttonIds,
  });

// Off the kiosk, or back on it.
export const setButtonActive = (id: number, isActive: boolean) =>
  send(
    "POST",
    `/api/buttons/${String(id)}/${isActive ? "reactivate" : "deactivate"}`,
    Button,
  );

// One button, whole, to edit.
export const fetchButton = (id: number, signal?: AbortSignal) =>
  getJsonOrNotFound(`/api/buttons/${String(id)}`, Button, signal);

// A new button at the end of a site's list, or a button saved whole: each
// refused with every rule it breaks.
export const createButton = (siteId: number, button: ButtonInput) =>
  send("POST", `/api/sites/${String(siteId)}/buttons`, Button, button);

export const saveButton = (id: number, button: ButtonInput) =>
  send("PUT", `/api/buttons/${String(id)}`, Button, button);

// Visits made with it keep what it showed (data model rule 1).
export const deleteButton = (id: number) =>
  send("DELETE", `/api/buttons/${String(id)}`, NoContent);

// A copy at the end of a site's list; the same site makes a duplicate.
export const copyButton = (id: number, siteId: number) =>
  send("POST", `/api/buttons/${String(id)}/copy`, Button, { siteId });

// Kiosk iPads (brief 3, C2), for admins: every site's.
// An image for the kiosk (a courier's logo, a delivery's directions
// photo), sent as base64. A file that isn't a PNG, JPEG or WebP, or is
// over the limit, is refused here as the API would refuse it, without
// sending 8 MB to be told so. The API re-encodes what it keeps.
export async function uploadImage(
  kind: ImageKind,
  file: Blob,
): Promise<SendResult<UploadedImage>> {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return refusedHere(
      "Choose a PNG, JPEG or WebP image.",
      "image_not_supported",
    );
  }
  if (file.size > IMAGE_LIMITS.maxBytes) {
    return refusedHere(
      "The image is too large. Choose one under 8 MB.",
      "image_too_large",
    );
  }
  const data = await base64Of(file);
  if (data === null) {
    return refusedHere("The image couldn't be read.", "image_unreadable");
  }
  return send("POST", "/api/images", UploadedImage, { kind, data });
}

const refusedHere = (message: string, rule: string): Refusal => ({
  state: "refused",
  status: 400,
  code: "bad_request",
  message,
  details: [{ path: "data", rule }],
});

// A file's bytes in base64, or null if the browser can't read it.
function base64Of(file: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      const comma = url.indexOf(",");
      resolve(comma === -1 ? null : url.slice(comma + 1));
    };
    reader.onerror = () => {
      resolve(null);
    };
    reader.readAsDataURL(file);
  });
}

export const fetchDevices = (signal?: AbortSignal) =>
  getJson("/api/devices", DeviceList, signal);

// A new device at a site, with its pairing code, shown this once.
export const addDevice = (siteId: number, name: string) =>
  send("POST", "/api/devices", DevicePairingCode, { siteId, name });

const devicePath = (id: number, part = "") =>
  `/api/devices/${String(id)}${part}`;

export const renameDevice = (id: number, name: string) =>
  send("PATCH", devicePath(id), Device, { name });

// A new code; a token the device holds stops working at once.
export const pairDeviceAgain = (id: number) =>
  send("POST", devicePath(id, "/pair-again"), DevicePairingCode);

export const unpairDevice = (id: number) =>
  send("POST", devicePath(id, "/unpair"), Device);

// Refused for a device a visit came from (D70).
export const deleteDevice = (id: number) =>
  send("DELETE", devicePath(id), NoContent);

export const fetchHrtSync = (signal?: AbortSignal) =>
  getJson("/api/hrt-sync", HrtSyncStatus, signal);

// "Sync now": the sync starts in the background, and the answer is its
// status. Besides the usual results, someone else's sync may already be
// running, or the API may refuse (not an admin) with a message to show.
export type StartSyncResult =
  | ApiResult<HrtSyncStatus>
  | { state: "already-running" }
  | { state: "refused"; message: string };

export async function startHrtSync(): Promise<StartSyncResult> {
  let response: Response;
  try {
    response = await fetch("/api/hrt-sync", {
      method: "POST",
      headers: { Accept: "application/json" },
      redirect: "manual",
    });
  } catch {
    return { state: "unavailable" };
  }

  if (response.type === "opaqueredirect" || response.status === 401) {
    return { state: "signed-out" };
  }
  if (response.status === 409) return { state: "already-running" };
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 403) {
    const error = ErrorResponse.safeParse(body);
    return {
      state: "refused",
      message: error.success
        ? error.data.error.message
        : "You don't have permission to do that.",
    };
  }
  if (response.status !== 202) return { state: "unavailable" };
  const parsed = HrtSyncStatus.safeParse(body);
  return parsed.success
    ? { state: "ok", data: parsed.data }
    : { state: "unavailable" };
}

// Clears the sign-in's session cookies (SIGN_OUT_COOKIES), when the
// organisation says Sign out does.
export const signOut = () => send("POST", "/api/sign-out", NoContent);

// For a change answered with 204 and no body (a delete): its empty body
// reads as null, which is all this accepts.
export const NoContent: Schema<null> = {
  safeParse: (value) =>
    value === null ? { success: true, data: null } : { success: false },
};

// A change: the API's answer, or why it refused. A refusal carries the
// API's message, written to be shown, and for a refused body every problem
// found, each with where it is and the rule it breaks ({ path, rule }); the
// message describes the first (problems.ts puts each against its field).
export interface Refusal {
  state: "refused";
  status: number;
  code: ErrorCode;
  message: string;
  details: ErrorDetail[];
}

export type SendResult<T> = ApiResult<T> | Refusal;

// Sends a change (POST, PUT, PATCH or DELETE) with an optional JSON body,
// and checks a successful answer against its schema. The CSRF check (D21)
// sees a same-origin fetch. A 401 or a redirect is signed out; a refusal
// whose body isn't the API's error shape, a 5xx, or no answer at all is
// unavailable.
export async function send<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  schema: Schema<T>,
  body?: unknown,
): Promise<SendResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      redirect: "manual",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    return { state: "unavailable" };
  }

  if (response.type === "opaqueredirect" || response.status === 401) {
    return { state: "signed-out" };
  }
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok) {
    const parsed = schema.safeParse(answer);
    return parsed.success
      ? { state: "ok", data: parsed.data }
      : { state: "unavailable" };
  }
  const error = ErrorResponse.safeParse(answer);
  if (response.status >= 500 || !error.success) return { state: "unavailable" };
  return {
    state: "refused",
    status: response.status,
    code: error.data.error.code,
    message: error.data.error.message,
    details: error.data.error.details ?? [],
  };
}
