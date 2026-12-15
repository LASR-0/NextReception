import type {
  DeviceList,
  DevicePairingCode,
  HrtSyncStatus,
  Me,
} from "@nextreception/contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aDevice, NORTH, WEST } from "./test/devices.js";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";

// The Devices page (brief 5, E1): a site's reception iPads, and an admin
// adding, renaming, pairing again, unpairing and deleting them. Invented
// organisation, sites and devices.

const admin: Me = {
  email: "alex.example@example.org",
  name: "Alex Example",
  isAdmin: true,
  hasSiteRole: false,
  personId: null,
  siteId: NORTH.id,
  sites: [NORTH, WEST],
};

const frontDesk = aDevice({ id: 1, name: "Front desk" });
const sideDoor = aDevice({
  id: 2,
  name: "Side door",
  isOnline: false,
  lastSeenAt: "2026-12-13T23:40:00Z",
  batteryLevel: 0.09,
  isCharging: false,
  offlineAlertSentAt: "2026-12-13T23:55:00Z",
});
const spare = aDevice({
  id: 3,
  name: "Spare",
  pairing: "UNPAIRED",
  pairedAt: null,
  isOnline: false,
  lastSeenAt: null,
  batteryLevel: null,
  isCharging: null,
  appVersion: null,
});
const westDesk = aDevice({ id: 4, name: "West desk", site: WEST });
const listed: DeviceList = {
  devices: [frontDesk, sideDoor, spare, westDesk],
  onlineMinutes: 3,
  offlineAlertMinutes: 15,
};
const synced: HrtSyncStatus = {
  running: false,
  runningSince: null,
  lastSucceededAt: null,
  lastRun: null,
};

// A new code, as adding or pairing again gives it.
const codeFor = (
  device: typeof frontDesk,
  pairingCode: string,
): DevicePairingCode => ({
  device: {
    ...device,
    pairing: "CODE_WAITING",
    pairingExpiresAt: "2026-12-14T00:10:00Z",
  },
  pairingCode,
  pairingExpiresAt: "2026-12-14T00:10:00Z",
});

const refusal = (
  status: number,
  code: string,
  message: string,
  path: string,
  rule: string,
): FakeAnswer => ({
  status,
  body: {
    error: { code, message, requestId: "req-1", details: [{ path, rule }] },
  },
});

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/hrt-sync": ok(synced),
    "/api/devices": ok(listed),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const card = async (name: string) => screen.findByRole("listitem", { name });
const fact = (within_: HTMLElement, term: string) =>
  within(within_).getByText(term).nextElementSibling?.textContent;
const fetchedAgain = (asked: string[]) =>
  asked.filter((a) => a === "/api/devices").length;

test("lists the site's devices with their status, check-in, battery and version", async () => {
  signedInAs(admin);
  renderAt("/devices");

  const front = await card("Front desk");
  await waitFor(() => {
    expect(window.location.search).toBe("?site=1");
  });
  expect(
    within(screen.getByRole("list", { name: "Devices" }))
      .getAllByRole("heading")
      .map((heading) => heading.textContent),
  ).toEqual(["Front desk", "Side door", "Spare"]);
  expect(within(front).getByText("Online")).toBeDefined();
  expect(fact(front, "Last check-in")).toBe("Just now");
  expect(fact(front, "Battery")).toBe("86%, charging");
  expect(fact(front, "App version")).toBe("1.0 (14)");
  expect(fact(front, "Paired")).toBe("26 Nov 2026");

  const side = await card("Side door");
  expect(within(side).getByText("Offline")).toBeDefined();
  expect(fact(side, "Battery")).toBe("9%");
  expect(within(side).getByRole("note").textContent).toBe(
    "Stopped checking in at 9:40 am. An admin alert was emailed at 9:55 am. Check its charger, the Wi-Fi and that the app is open.",
  );

  const unpaired = await card("Spare");
  expect(within(unpaired).getByText("Not paired")).toBeDefined();
  expect(within(unpaired).queryByText("Last check-in")).toBeNull();
  expect(within(unpaired).queryByRole("button", { name: "Unpair" })).toBeNull();

  expect(
    screen.getByText(/If one stops for 15 minutes, one admin alert is emailed/),
  ).toBeDefined();
});

test("adds a device and shows its code with when it expires", async () => {
  const asked = signedInAs(admin, {
    "POST /api/devices": {
      status: 201,
      body: codeFor(aDevice({ id: 9, name: "Kiosk two" }), "482913"),
    },
  });
  renderAt("/devices?site=1");
  const user = userEvent.setup();
  await card("Front desk");

  await user.click(screen.getByRole("button", { name: "Add device" }));
  const adding = await screen.findByRole("dialog", {
    name: "Add a device at Example North",
  });
  await user.type(
    within(adding).getByRole("textbox", { name: "Name" }),
    "Kiosk two",
  );
  const before = fetchedAgain(asked);
  await user.click(within(adding).getByRole("button", { name: "Add" }));

  expect(asked).toContain('POST /api/devices {"siteId":1,"name":"Kiosk two"}');
  const code = await screen.findByRole("dialog", { name: "Pair Kiosk two" });
  expect(within(code).getByLabelText("Code 482913").textContent).toBe(
    "482 913",
  );
  expect(
    within(code).getByText(/It works once, until 10:10 am\./),
  ).toBeDefined();
  await waitFor(() => {
    expect(fetchedAgain(asked)).toBeGreaterThan(before);
  });
});

test("a name the API refuses says why against the field", async () => {
  const asked = signedInAs(admin, {
    "POST /api/devices": refusal(
      400,
      "bad_request",
      "A device's name can be at most 60 characters.",
      "name",
      "too_big",
    ),
  });
  renderAt("/devices?site=1");
  const user = userEvent.setup();
  await card("Front desk");

  await user.click(screen.getByRole("button", { name: "Add device" }));
  const adding = await screen.findByRole("dialog", {
    name: "Add a device at Example North",
  });
  // A blank name isn't sent.
  await user.click(within(adding).getByRole("button", { name: "Add" }));
  expect(await within(adding).findByText("Enter a name.")).toBeDefined();
  expect(asked).not.toContain('POST /api/devices {"siteId":1,"name":""}');

  // The name field has the focus from the start.
  await user.keyboard("x");
  await user.click(within(adding).getByRole("button", { name: "Add" }));
  expect(
    await within(adding).findByText(
      "A device's name can be at most 60 characters.",
    ),
  ).toBeDefined();
});

test("the code gives way to Paired once the iPad pairs with it", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: new Date("2026-12-14T00:00:00Z"),
  });
  const kiosk = aDevice({
    id: 9,
    name: "Kiosk two",
    pairing: "CODE_WAITING",
    pairedAt: null,
    isOnline: false,
    lastSeenAt: null,
  });
  // Changed below, as the API's answers change when the iPad pairs.
  const answers: Record<string, FakeAnswer> = {
    "/api/me": ok(admin),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/devices": ok(listed),
    "POST /api/devices": { status: 201, body: codeFor(kiosk, "482913") },
  };
  const asked = fakeApi(answers);
  renderAt("/devices?site=1");
  const user = userEvent.setup();
  await card("Front desk");

  await user.click(screen.getByRole("button", { name: "Add device" }));
  const adding = await screen.findByRole("dialog", {
    name: "Add a device at Example North",
  });
  await user.type(
    within(adding).getByRole("textbox", { name: "Name" }),
    "Kiosk two",
  );
  await user.click(within(adding).getByRole("button", { name: "Add" }));
  const code = await screen.findByRole("dialog", { name: "Pair Kiosk two" });
  expect(within(code).queryByText("Paired. It's ready to use.")).toBeNull();

  // The iPad pairs; the list is fetched again within five seconds.
  answers["/api/devices"] = ok({
    ...listed,
    devices: [
      ...listed.devices,
      {
        ...kiosk,
        pairing: "PAIRED",
        pairedAt: "2026-12-14T00:01:00Z",
        isOnline: true,
        lastSeenAt: "2026-12-14T00:01:00Z",
      },
    ],
  });
  const before = fetchedAgain(asked);
  act(() => {
    vi.advanceTimersByTime(5_000);
  });
  await waitFor(() => {
    expect(fetchedAgain(asked)).toBeGreaterThan(before);
  });
  expect(
    await within(code).findByText("Paired. It's ready to use."),
  ).toBeDefined();
});

test("renames a device", async () => {
  const asked = signedInAs(admin, {
    "PATCH /api/devices/1": ok({ ...frontDesk, name: "Main desk" }),
  });
  renderAt("/devices?site=1");
  const user = userEvent.setup();
  const front = await card("Front desk");

  await user.click(within(front).getByRole("button", { name: "Rename" }));
  const renaming = await screen.findByRole("dialog", {
    name: "Rename Front desk",
  });
  const field = within(renaming).getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "Main desk");
  await user.click(within(renaming).getByRole("button", { name: "Save" }));

  expect(asked).toContain('PATCH /api/devices/1 {"name":"Main desk"}');
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

test("pairs a device again once confirmed, showing the new code", async () => {
  const asked = signedInAs(admin, {
    "POST /api/devices/1/pair-again": ok(codeFor(frontDesk, "105276")),
  });
  renderAt("/devices?site=1");
  const user = userEvent.setup();
  const front = await card("Front desk");

  await user.click(within(front).getByRole("button", { name: "Pair again" }));
  const confirming = await screen.findByRole("dialog", {
    name: "Pair Front desk again?",
  });
  expect(
    within(confirming).getByText(
      "Its iPad stops working at once, until it's paired with the new code.",
    ),
  ).toBeDefined();
  expect(asked).not.toContain("POST /api/devices/1/pair-again");
  await user.click(
    within(confirming).getByRole("button", { name: "Pair again" }),
  );

  expect(asked).toContain("POST /api/devices/1/pair-again");
  const code = await screen.findByRole("dialog", { name: "Pair Front desk" });
  expect(within(code).getByLabelText("Code 105276").textContent).toBe(
    "105 276",
  );
});

test("unpairs a device once confirmed", async () => {
  const asked = signedInAs(admin, {
    "POST /api/devices/1/unpair": ok({
      ...frontDesk,
      pairing: "UNPAIRED",
      isOnline: false,
    }),
  });
  renderAt("/devices?site=1");
  const user = userEvent.setup();
  const front = await card("Front desk");

  await user.click(within(front).getByRole("button", { name: "Unpair" }));
  const confirming = await screen.findByRole("dialog", {
    name: "Unpair Front desk?",
  });
  const before = fetchedAgain(asked);
  await user.click(within(confirming).getByRole("button", { name: "Unpair" }));

  expect(asked).toContain("POST /api/devices/1/unpair");
  await waitFor(() => {
    expect(fetchedAgain(asked)).toBe(before + 1);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("deletes a device once confirmed, and says why when it can't", async () => {
  const asked = signedInAs(admin, {
    "DELETE /api/devices/3": { status: 204 },
    "DELETE /api/devices/1": refusal(
      409,
      "conflict",
      "Visitors have signed in on this device, so it stays on record. Unpair it instead.",
      "",
      "device_has_visits",
    ),
  });
  renderAt("/devices?site=1");
  const user = userEvent.setup();

  await user.click(
    within(await card("Spare")).getByRole("button", { name: "Delete" }),
  );
  await user.click(
    within(
      await screen.findByRole("dialog", { name: "Delete Spare?" }),
    ).getByRole("button", { name: "Delete" }),
  );
  expect(asked).toContain("DELETE /api/devices/3");

  await user.click(
    within(await card("Front desk")).getByRole("button", { name: "Delete" }),
  );
  await user.click(
    within(
      await screen.findByRole("dialog", { name: "Delete Front desk?" }),
    ).getByRole("button", { name: "Delete" }),
  );
  expect(asked).toContain("DELETE /api/devices/1");
  expect(
    await screen.findByText(
      "Visitors have signed in on this device, so it stays on record. Unpair it instead.",
    ),
  ).toBeDefined();
});

test("a site with no devices says how to add one", async () => {
  signedInAs(admin, {
    "/api/devices": ok({ ...listed, devices: [westDesk] }),
  });
  renderAt("/devices?site=1");

  expect(await screen.findByText("No devices at Example North")).toBeDefined();
  expect(screen.queryByText("West desk")).toBeNull();
});

test("is for admins only", async () => {
  const asked = signedInAs({ ...admin, isAdmin: false });
  renderAt("/devices");

  expect(await screen.findByText("You can't use this page")).toBeDefined();
  expect(asked).not.toContain("/api/devices");
});
