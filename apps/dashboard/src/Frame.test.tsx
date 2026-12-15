import type { Me } from "@nextreception/contract";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { browser } from "./browser.js";
import {
  type FakeAnswer,
  chosenIn,
  choose,
  fakeApi,
  ok,
  optionsIn,
  renderAt,
} from "./test/render.js";

// The frame (brief 5, A): each page at its own address, the menu by role,
// the header (organisation, site picker, who is signed in) and what shows
// before a page can. Invented organisation, people and sites.

const organisation = {
  name: "Example Health",
  logoUrl: null,
  signOutUrl: null,
};
const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const south = {
  id: 2,
  displayName: "Example South",
  timezone: "Australia/Sydney",
};
const staff: Me = {
  email: "sam.example@example.org",
  name: "Sam Example",
  isAdmin: false,
  hasSiteRole: false,
  personId: 7,
  siteId: south.id,
  sites: [north, south],
};
const admin: Me = {
  ...staff,
  email: "alex.example@example.org",
  name: "Alex Example",
  isAdmin: true,
};

function signedInAs(me: Me, answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok(organisation),
    ...answers,
  });
}

const menu = () => screen.queryByRole("navigation", { name: "Menu" });
const currentInMenu = () =>
  within(screen.getByRole("navigation", { name: "Menu" }))
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);
const menuLinks = () =>
  within(screen.getByRole("navigation", { name: "Menu" }))
    .getAllByRole("link")
    .map((link) => link.textContent);
const header = () => screen.getByRole("banner");
// The site picked, as the header's menu shows it.
const sitePicked = () => chosenIn("Site", header());
const hasSitePicker = () =>
  within(header()).queryByRole("button", {
    name: (name) => name.startsWith("Site "),
  }) !== null;

// The pages

test("the start opens Visits, marked in the menu, with the admins' pages for admins", async () => {
  signedInAs(admin);
  renderAt("/");

  await waitFor(() => {
    expect(window.location.pathname).toBe("/visits");
  });
  expect(await screen.findByRole("heading", { name: "Visits" })).toBeDefined();
  expect(currentInMenu()).toEqual(["Visits"]);
  expect(menuLinks()).toEqual([
    "Visits",
    "Kiosk setup",
    "People",
    "Devices",
    "Sites",
  ]);
});

test("for anyone else, the start opens Visits too, and People isn't in the menu", async () => {
  signedInAs(staff);
  renderAt("/");

  await waitFor(() => {
    expect(window.location.pathname).toBe("/visits");
  });
  expect(await screen.findByRole("heading", { name: "Visits" })).toBeDefined();
  expect(menuLinks()).toEqual(["Visits"]);
});

test("who is signed in, in the header, opens the You page", async () => {
  signedInAs(admin);
  renderAt("/people");
  const user = userEvent.setup();

  const person = await within(header()).findByRole("link", {
    name: "Alex Example",
  });
  expect(person.getAttribute("aria-current")).toBeNull();
  await user.click(person);

  expect(window.location.pathname).toBe("/you");
  expect(await screen.findByRole("heading", { name: "You" })).toBeDefined();
  expect(person.getAttribute("aria-current")).toBe("page");
  expect(currentInMenu()).toEqual([]);
  expect(screen.getByText("Admin")).toBeDefined();
});

test("who is signed in shows their email when HRT has no name", async () => {
  signedInAs({ ...staff, name: null });
  renderAt("/you");

  expect(
    await within(header()).findByRole("link", {
      name: "sam.example@example.org",
    }),
  ).toBeDefined();
});

test("following the menu opens a page at its own address", async () => {
  signedInAs(admin);
  renderAt("/you");
  const user = userEvent.setup();

  await user.click(await screen.findByRole("link", { name: "People" }));

  expect(window.location.pathname).toBe("/people");
  expect(await screen.findByRole("heading", { name: "People" })).toBeDefined();
  expect(currentInMenu()).toEqual(["People"]);
});

test("an admins' page opened by anyone else says so, and shows nothing else", async () => {
  const asked = signedInAs(staff);
  renderAt("/people");

  expect(
    await screen.findByRole("heading", { name: "You can't use this page" }),
  ).toBeDefined();
  expect(screen.queryByRole("heading", { name: "People" })).toBeNull();
  expect(asked).not.toContain("/api/hrt-sync");
  expect(menuLinks()).toEqual(["Visits"]);
  expect(currentInMenu()).toEqual([]);
});

test("an address with no page says so, with a way back to the start", async () => {
  signedInAs(admin);
  renderAt("/no-such-page");

  expect(
    await screen.findByRole("heading", { name: "There's no page here" }),
  ).toBeDefined();
  expect(currentInMenu()).toEqual([]);

  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: "Go to the start" }));
  await waitFor(() => {
    expect(window.location.pathname).toBe("/visits");
  });
});

test("brief 1's #account bookmark opens You", async () => {
  signedInAs(admin);
  renderAt("/#account");
  await waitFor(() => {
    expect(window.location.pathname).toBe("/you");
  });
  expect(await screen.findByRole("heading", { name: "You" })).toBeDefined();
});

test("brief 1's #people bookmark opens People", async () => {
  signedInAs(admin);
  renderAt("/#people");
  await waitFor(() => {
    expect(window.location.pathname).toBe("/people");
  });
  expect(await screen.findByRole("heading", { name: "People" })).toBeDefined();
});

// Before a page can show

test("signed out, every page says so and offers a reload, showing nothing else", async () => {
  fakeApi({ "/api/me": { status: 401 }, "/api/organisation": { status: 401 } });
  renderAt("/people");

  expect(await screen.findByText("You're signed out")).toBeDefined();
  // Primer's Banner renders its actions twice, in two orders, and its CSS
  // shows the one for the layout. happy-dom applies no CSS: both are here.
  expect(
    screen.getAllByRole("button", { name: "Reload" }).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByRole("heading", { name: "People" })).toBeNull();
  expect(menu()).toBeNull();
  // With no organisation, the header shows just the product name.
  expect(screen.getByRole("heading", { level: 1 }).textContent.trim()).toBe(
    "Reception",
  );
  expect(within(header()).queryByRole("link")).toBeNull();
});

test("with the API out of reach, the page says so", async () => {
  fakeApi({ "/api/me": { status: 502 } });
  renderAt("/you");

  expect(await screen.findByText("We couldn't reach the server")).toBeDefined();
  expect(screen.queryByRole("heading", { name: "You" })).toBeNull();
});

// The header

test("the header names the organisation, and the tab's title follows", async () => {
  signedInAs(staff);
  renderAt("/you");

  const heading = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => {
    expect(heading.textContent).toContain("Example Health");
  });
  expect(document.title).toBe("Reception · Example Health");
});

test("the organisation's logo shows before its name, and goes if it won't load", async () => {
  signedInAs(staff, {
    "/api/organisation": ok({ ...organisation, logoUrl: "/api/logo" }),
  });
  renderAt("/you");

  const heading = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => {
    expect(heading.textContent).toBe("Example Health Reception");
  });
  const logo = heading.querySelector("img");
  expect(logo?.getAttribute("src")).toBe("/api/logo");
  // The name is beside it, so it's not said twice.
  expect(logo?.getAttribute("alt")).toBe("");

  if (logo !== null) fireEvent.error(logo);
  await waitFor(() => {
    expect(heading.querySelector("img")).toBeNull();
  });
  expect(heading.textContent).toBe("Example Health Reception");
});

test("names are shown as text, never as markup", async () => {
  signedInAs(
    { ...staff, name: "<i>Sam</i> Example" },
    {
      "/api/organisation": ok({
        name: "<b>Example</b> Health",
        logoUrl: null,
        signOutUrl: null,
      }),
    },
  );
  renderAt("/you");

  const heading = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => {
    expect(heading.textContent).toContain("<b>Example</b> Health");
  });
  expect(
    within(header()).getByRole("link", { name: "<i>Sam</i> Example" }),
  ).toBeDefined();
  expect(header().querySelector("b, i")).toBeNull();
});

// The site picker: admins choose (Luke, 15 Dec)

test("the site picker starts at the admin's own site", async () => {
  signedInAs(admin);
  renderAt("/you");

  const user = userEvent.setup();
  await waitFor(() => {
    expect(sitePicked()).toBe("Example South");
  });
  expect(await optionsIn(user, "Site", header())).toEqual([
    "Example North",
    "Example South",
  ]);
});

test("a site chosen is remembered in this browser", async () => {
  signedInAs(admin);
  const first = renderAt("/you");
  const user = userEvent.setup();

  await waitFor(() => {
    expect(sitePicked()).toBe("Example South");
  });
  await choose(user, "Site", "Example North", header());
  expect(sitePicked()).toBe("Example North");
  first.unmount();

  renderAt("/you");
  await waitFor(() => {
    expect(sitePicked()).toBe("Example North");
  });
});

test("with no site of their own, the picker starts at the first site", async () => {
  signedInAs({ ...admin, siteId: null });
  renderAt("/you");

  await waitFor(() => {
    expect(sitePicked()).toBe("Example North");
  });
});

test("with one site, the header names it and offers no choice", async () => {
  signedInAs({ ...admin, sites: [north], siteId: null });
  renderAt("/you");

  expect(await within(header()).findByText("Example North")).toBeDefined();
  expect(hasSitePicker()).toBe(false);
});

test("with no sites yet, there's no site picker", async () => {
  signedInAs({ ...admin, sites: [], siteId: null });
  renderAt("/you");

  expect(await screen.findByRole("heading", { name: "You" })).toBeDefined();
  expect(hasSitePicker()).toBe(false);
});

test("anyone else sees their own site named, with no choice, whatever was chosen before", async () => {
  window.localStorage.setItem("nextreception.site", String(north.id));
  signedInAs(staff);
  renderAt("/you");

  expect(await within(header()).findByText("Example South")).toBeDefined();
  expect(hasSitePicker()).toBe(false);
});

test("anyone else with no site of their own sees the first site named", async () => {
  signedInAs({ ...staff, siteId: null });
  renderAt("/you");

  expect(await within(header()).findByText("Example North")).toBeDefined();
  expect(hasSitePicker()).toBe(false);
});

test("anyone else following a link to another site's page sees that site named", async () => {
  signedInAs(staff, { "/api/visits": ok({ visits: [] }) });
  renderAt(`/visits?site=${String(north.id)}`);

  expect(await within(header()).findByText("Example North")).toBeDefined();
  expect(hasSitePicker()).toBe(false);
});

// Light or dark

const colourMode = () =>
  document.documentElement.getAttribute("data-color-mode");

// Clicked with fireEvent: Primer's tooltip on the toggle, which opens as
// user-event moves to and focuses it, never settles in happy-dom once the
// button's label changes. It works in a browser.
test("the page follows the system until the toggle picks the other mode, which is remembered", async () => {
  signedInAs(staff);
  const first = renderAt("/you");

  const toDark = await within(header()).findByRole("button", {
    name: "Switch to dark mode",
  });
  expect(colourMode()).toBe("auto");
  fireEvent.click(toDark);
  expect(colourMode()).toBe("dark");
  fireEvent.click(
    within(header()).getByRole("button", { name: "Switch to light mode" }),
  );
  expect(colourMode()).toBe("light");
  fireEvent.click(
    within(header()).getByRole("button", { name: "Switch to dark mode" }),
  );
  first.unmount();

  renderAt("/you");
  expect(
    await within(header()).findByRole("button", {
      name: "Switch to light mode",
    }),
  ).toBeDefined();
});

test("the toggle shows even when nobody is signed in", async () => {
  fakeApi({});
  renderAt("/you");

  expect(
    await within(header()).findByRole("button", {
      name: "Switch to dark mode",
    }),
  ).toBeDefined();
});

// Sign out

test("Sign out goes to the sign-out address the deployment gives", async () => {
  signedInAs(staff, {
    "/api/organisation": ok({
      ...organisation,
      signOutUrl: "https://auth.example.org/logout",
    }),
  });
  renderAt("/you");

  const signOut = await within(header()).findByRole("link", {
    name: "Sign out",
  });
  expect(signOut.getAttribute("href")).toBe("https://auth.example.org/logout");
});

test("Sign out clears the sign-in's cookies, then goes back to the start to sign in", async () => {
  const go = vi.spyOn(browser, "go").mockImplementation(() => undefined);
  const asked = signedInAs(staff, {
    "/api/organisation": ok({ ...organisation, signOutClearsCookies: true }),
    "POST /api/sign-out": { status: 204 },
  });
  renderAt("/you");
  const user = userEvent.setup();

  await user.click(
    await within(header()).findByRole("button", { name: "Sign out" }),
  );
  await waitFor(() => {
    expect(go).toHaveBeenCalledWith("/");
  });
  expect(asked).toContain("POST /api/sign-out");
  go.mockRestore();
});

test("after clearing the cookies, Sign out goes to the sign-out address if there is one", async () => {
  const go = vi.spyOn(browser, "go").mockImplementation(() => undefined);
  signedInAs(staff, {
    "/api/organisation": ok({
      ...organisation,
      signOutUrl: "https://auth.example.org/logout",
      signOutClearsCookies: true,
    }),
    "POST /api/sign-out": { status: 204 },
  });
  renderAt("/you");
  const user = userEvent.setup();

  await user.click(
    await within(header()).findByRole("button", { name: "Sign out" }),
  );
  await waitFor(() => {
    expect(go).toHaveBeenCalledWith("https://auth.example.org/logout");
  });
  go.mockRestore();
});

test("says so when Sign out couldn't clear the cookies, and stays", async () => {
  const go = vi.spyOn(browser, "go").mockImplementation(() => undefined);
  signedInAs(staff, {
    "/api/organisation": ok({ ...organisation, signOutClearsCookies: true }),
    "POST /api/sign-out": { status: 503 },
  });
  renderAt("/you");
  const user = userEvent.setup();

  await user.click(
    await within(header()).findByRole("button", { name: "Sign out" }),
  );
  expect(
    await within(header()).findByText("Couldn’t sign out. Try again."),
  ).toBeDefined();
  expect(go).not.toHaveBeenCalled();
  go.mockRestore();
});

test("with no sign-out address, there's no Sign out", async () => {
  signedInAs(staff);
  renderAt("/you");

  expect(
    await within(header()).findByRole("link", { name: "Sam Example" }),
  ).toBeDefined();
  expect(within(header()).queryByRole("link", { name: "Sign out" })).toBeNull();
});
