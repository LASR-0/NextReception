import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import { type FakeAnswer, fakeApi, ok, renderAt } from "./test/render.js";

// The frame (brief 5, A1 and A2): each page at its own address, the menu,
// and the organisation in the header. Invented organisation and person.

const organisation = { name: "Example Health", logoUrl: null };
const me = {
  email: "sam.example@example.org",
  name: "Sam Example",
  isAdmin: false,
  hasSiteRole: false,
  personId: 7,
  siteId: 1,
  sites: [
    { id: 1, displayName: "Example North", timezone: "Australia/Brisbane" },
  ],
};

function signedIn(answers: Record<string, FakeAnswer> = {}) {
  return fakeApi({
    "/api/me": ok(me),
    "/api/organisation": ok(organisation),
    ...answers,
  });
}

const menu = () => screen.getByRole("navigation", { name: "Menu" });
const currentInMenu = () =>
  within(menu())
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

test("the start opens People, marked in the menu", async () => {
  signedIn();
  renderAt("/");

  await waitFor(() => {
    expect(window.location.pathname).toBe("/people");
  });
  expect(await screen.findByRole("heading", { name: "People" })).toBeDefined();
  expect(currentInMenu()).toEqual(["People"]);
});

test("following the menu opens a page at its own address", async () => {
  signedIn();
  renderAt("/people");
  const user = userEvent.setup();

  await user.click(within(menu()).getByRole("link", { name: "You" }));

  expect(window.location.pathname).toBe("/you");
  expect(await screen.findByRole("heading", { name: "You" })).toBeDefined();
  expect(currentInMenu()).toEqual(["You"]);
  expect(await screen.findByText("Sam Example")).toBeDefined();
  expect(screen.getByText("Staff")).toBeDefined();
});

test("opening a page's address directly opens that page", async () => {
  signedIn();
  renderAt("/you");

  expect(await screen.findByRole("heading", { name: "You" })).toBeDefined();
  expect(currentInMenu()).toEqual(["You"]);
});

test("an address with no page says so, with a way back to the start", async () => {
  signedIn();
  renderAt("/visits/no-such-thing");

  expect(
    await screen.findByRole("heading", { name: "There's no page here" }),
  ).toBeDefined();
  expect(currentInMenu()).toEqual([]);

  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: "Go to the start" }));
  await waitFor(() => {
    expect(window.location.pathname).toBe("/people");
  });
});

test("brief 1's #account bookmark opens You", async () => {
  signedIn();
  renderAt("/#account");
  await waitFor(() => {
    expect(window.location.pathname).toBe("/you");
  });
  expect(await screen.findByRole("heading", { name: "You" })).toBeDefined();
});

test("brief 1's #people bookmark opens People", async () => {
  signedIn();
  renderAt("/#people");
  await waitFor(() => {
    expect(window.location.pathname).toBe("/people");
  });
  expect(currentInMenu()).toEqual(["People"]);
});

test("the header names the organisation, and the tab's title follows", async () => {
  signedIn();
  renderAt("/you");

  const header = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => {
    expect(header.textContent).toContain("Example Health");
  });
  expect(document.title).toBe("Reception · Example Health");
});

test("the organisation's logo stands for its name, which shows if the logo won't load", async () => {
  signedIn({
    "/api/organisation": ok({ ...organisation, logoUrl: "/api/logo" }),
  });
  renderAt("/you");

  const logo = await screen.findByRole("img", { name: "Example Health" });
  expect(logo.getAttribute("src")).toBe("/api/logo");

  fireEvent.error(logo);
  await waitFor(() => {
    expect(screen.queryByRole("img")).toBeNull();
  });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
    "Example Health",
  );
});

test("an organisation's name is shown as text, never as markup", async () => {
  signedIn({
    "/api/organisation": ok({ name: "<b>Example</b> Health", logoUrl: null }),
  });
  renderAt("/you");

  const header = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => {
    expect(header.textContent).toContain("<b>Example</b> Health");
  });
  expect(header.querySelector("b")).toBeNull();
});

test("signed out, the You page says so and offers a reload", async () => {
  fakeApi({ "/api/me": { status: 401 }, "/api/organisation": { status: 401 } });
  renderAt("/you");

  expect(await screen.findByText("You're signed out")).toBeDefined();
  // Primer's Banner renders its actions twice, in two orders, and its CSS
  // shows the one for the layout. happy-dom applies no CSS: both are here.
  expect(
    screen.getAllByRole("button", { name: "Reload" }).length,
  ).toBeGreaterThan(0);
  // With no organisation, the header shows just the product name.
  expect(screen.getByRole("heading", { level: 1 }).textContent.trim()).toBe(
    "Reception",
  );
});

test("with the API out of reach, the You page says so", async () => {
  fakeApi({ "/api/me": { status: 502 } });
  renderAt("/you");

  expect(await screen.findByText("We couldn't reach the server")).toBeDefined();
});
