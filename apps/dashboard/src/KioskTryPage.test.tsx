import type { KioskConfig, KioskField, Me } from "@nextreception/contract";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import { fakeApi, ok, renderAt } from "./test/render.js";
import { aSite, previewOf } from "./test/sites.js";

// Kiosk setup's Try it tab (Luke, 15 Dec): the kiosk used as a visitor
// would, from the setup's configuration, sending nothing. Invented
// organisation, site, people, couriers and wording.

const north = {
  id: 1,
  displayName: "Example North",
  timezone: "Australia/Brisbane",
};
const admin: Me = {
  email: "alex.example@example.org",
  name: "Alex Example",
  isAdmin: true,
  hasSiteRole: false,
  personId: null,
  siteId: north.id,
  sites: [north],
};
const site = aSite();

const question = (
  id: number,
  type: Exclude<KioskField["type"], "CHOICE">,
  title: string,
  required = true,
): KioskField => ({ id, type, title, placeholder: null, required });

const config: KioskConfig = {
  ...previewOf(site),
  buttons: [
    {
      type: "CHECK_IN",
      id: 1,
      label: "Here for a meeting",
      description: "Find who you're seeing",
      thanksHeader: "Thanks, you're signed in",
      thanksBody: "Your host is on their way.",
      returningVisitors: false,
      fields: [
        question(10, "FULL_NAME", "What's your name?"),
        question(11, "EMAIL", "Your email?", false),
        question(12, "HOST", "Who are you here to see?"),
      ],
      hostScope: "BOTH",
    },
    {
      type: "DELIVERY",
      id: 2,
      label: "Deliveries",
      description: "Drop off a parcel",
      thanksHeader: "Thanks for the delivery",
      thanksBody: "Leave it on the bench.",
      returningVisitors: false,
      fields: [
        question(20, "COURIER", "Who are you delivering for?"),
        question(21, "HOST", "Who is it for?"),
      ],
      couriers: [
        { id: 1, name: "Example Freight", routing: "DISPATCH", logoUrl: null },
        { id: 2, name: "Example Parcels", routing: "RECIPIENT", logoUrl: null },
      ],
      hostScope: "PEOPLE",
      deliveryDirections: "Round the back, to the roller door.",
      directionsPhotoUrl: null,
    },
    {
      type: "SIGN_OUT",
      id: 3,
      label: "Leaving",
      description: null,
      thanksHeader: "Goodbye",
      thanksBody: "Thanks for coming.",
    },
  ],
  departments: [{ id: 7, name: "Workshop" }],
};

function tryingIt(configured: KioskConfig = config) {
  const asked = fakeApi({
    "/api/me": ok(admin),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites/1": ok(site),
    "/api/sites/1/kiosk-config": ok(configured),
    // The API's search, as the kiosk's (its own tests check the matching).
    "POST /api/sites/1/hosts/search": ok({
      results: [
        {
          kind: "PERSON",
          personId: 5,
          name: "Sam Example",
          title: "Fitter",
          departmentName: "Workshop",
          basedAt: null,
        },
        {
          kind: "PERSON",
          personId: 6,
          name: "Robin Sample",
          title: null,
          departmentName: "Office",
          basedAt: "Example South",
        },
        { kind: "DEPARTMENT", departmentId: 7, name: "Workshop" },
      ],
      more: true,
    }),
  });
  renderAt("/kiosk/try");
  return asked;
}

const kiosk = () => screen.findByRole("region", { name: "The kiosk, to try" });

test("Kiosk setup has a tab to try the kiosk", async () => {
  tryingIt();
  const tab = await screen.findByRole("link", { name: "Try it" });
  expect(tab.getAttribute("aria-current")).toBe("page");
  expect(
    await screen.findByRole("heading", { name: "Try the kiosk" }),
  ).toBeDefined();
});

test("signs in from the home screen to Thanks, one question to a screen, and sends nothing", async () => {
  const user = userEvent.setup();
  const asked = tryingIt();
  const ipad = within(await kiosk());

  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  expect(ipad.getByText("What brings you in today?")).toBeDefined();
  await user.click(ipad.getByRole("button", { name: /Here for a meeting/ }));

  // A typed answer, with Next only once there is one.
  expect(ipad.getByText("Step 1 of 3")).toBeDefined();
  expect(
    ipad.getByRole<HTMLButtonElement>("button", { name: "Next" }).disabled,
  ).toBe(true);
  await user.type(
    ipad.getByRole("textbox", { name: "What's your name?" }),
    "Pat Example",
  );
  await user.click(ipad.getByRole("button", { name: "Next" }));

  // Checked as the API checks it; one that needn't be answered skips.
  await user.type(ipad.getByRole("textbox", { name: "Your email?" }), "pat");
  await user.click(ipad.getByRole("button", { name: "Next" }));
  expect(ipad.getByRole("alert").textContent).toBe(
    "This isn't an email address.",
  );
  await user.clear(ipad.getByRole("textbox", { name: "Your email?" }));
  await user.click(ipad.getByRole("button", { name: "Skip" }));

  // The search asks the API as the kiosk would, for this button, once
  // there are two letters; other sites' people say where they're based.
  await user.type(
    ipad.getByRole("searchbox", { name: "Who are you here to see?" }),
    "sam",
  );
  const found = within(await ipad.findByRole("list", { name: "Found" }));
  expect(found.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "SESam ExampleFitter · Workshop",
    "RSRobin SampleBased at Example SouthOffice",
    "WorkshopDepartment",
  ]);
  expect(
    ipad.getByText("More match than are shown. Type more of the name."),
  ).toBeDefined();
  await user.click(found.getByRole("button", { name: /Sam Example/ }));

  expect(ipad.getByText("Thanks, you're signed in")).toBeDefined();
  expect(
    ipad.getByText(
      "On the iPad, this visit would go to Sam Example. Nobody is told while you try it.",
    ),
  ).toBeDefined();
  // Nothing sent but the search, its query in the body.
  const sent = asked.filter((a) => !a.startsWith("/"));
  expect(sent.length).toBeGreaterThan(0);
  expect(new Set(sent)).toEqual(
    new Set(['POST /api/sites/1/hosts/search {"buttonId":1,"query":"sam"}']),
  );
});

test("asks a driver who it's for only after a courier that goes to them, and shows dispatch's directions", async () => {
  const user = userEvent.setup();
  tryingIt();
  const ipad = within(await kiosk());

  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  await user.click(ipad.getByRole("button", { name: /Deliveries/ }));
  expect(ipad.getByText("Step 1 of 1")).toBeDefined();
  // Only the couriers set up: no built-in "Someone else".
  expect(ipad.queryByRole("button", { name: /Someone else/ })).toBeNull();
  await user.click(ipad.getByRole("button", { name: "Example Freight" }));
  expect(ipad.getByText("Round the back, to the roller door.")).toBeDefined();
  await user.click(ipad.getByRole("button", { name: "Next" }));
  expect(ipad.getByText("Thanks for the delivery")).toBeDefined();
  expect(ipad.getByText(/this visit would go to Deliveries/)).toBeDefined();

  await user.click(ipad.getByRole("button", { name: "Done" }));
  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  await user.click(ipad.getByRole("button", { name: /Deliveries/ }));
  await user.click(ipad.getByRole("button", { name: "Example Parcels" }));
  expect(ipad.getByText("Step 2 of 2")).toBeDefined();
  expect(ipad.getByRole("searchbox", { name: "Who is it for?" })).toBeDefined();
});

test("shows couriers' logos, and directions that are only a photo", async () => {
  const user = userEvent.setup();
  tryingIt({
    ...config,
    buttons: config.buttons.map((button) =>
      button.type === "DELIVERY"
        ? {
            ...button,
            couriers: button.couriers.map((courier) =>
              courier.id === 1
                ? { ...courier, logoUrl: "/api/images/81" }
                : courier,
            ),
            deliveryDirections: null,
            directionsPhotoUrl: "/api/images/82",
          }
        : button,
    ),
  });
  const ipad = within(await kiosk());

  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  await user.click(ipad.getByRole("button", { name: /Deliveries/ }));
  const freight = ipad.getByRole("button", { name: "Example Freight" });
  expect(freight.querySelector("img")?.getAttribute("src")).toBe(
    "/api/images/81",
  );
  expect(
    ipad.getByRole("button", { name: "Example Parcels" }).querySelector("img"),
  ).toBeNull();
  await user.click(freight);
  expect(ipad.getByText("Where to go")).toBeDefined();
  expect(
    ipad
      .getByRole("img", { name: "A photo of where to go" })
      .getAttribute("src"),
  ).toBe("/api/images/82");
  await user.click(ipad.getByRole("button", { name: "Next" }));
  expect(ipad.getByText("Thanks for the delivery")).toBeDefined();
});

test("a visitor signed in while trying it can sign out again", async () => {
  const user = userEvent.setup();
  tryingIt();
  const ipad = within(await kiosk());

  await user.click(ipad.getByRole("button", { name: "Leaving? Sign out" }));
  expect(ipad.getByText("0 people signed in at Example North")).toBeDefined();
  await user.click(ipad.getByRole("button", { name: "Back" }));

  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  await user.click(ipad.getByRole("button", { name: /Here for a meeting/ }));
  await user.type(
    ipad.getByRole("textbox", { name: "What's your name?" }),
    "Pat Example{Enter}",
  );
  await user.click(ipad.getByRole("button", { name: "Skip" }));
  await user.type(ipad.getByRole("searchbox"), "work");
  await user.click(
    await ipad.findByRole("button", { name: "Workshop Department" }),
  );
  await user.click(ipad.getByRole("button", { name: "Done" }));

  // The sign-out button on the button screen goes there too.
  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  await user.click(ipad.getByRole("button", { name: "Leaving" }));
  expect(ipad.getByText("1 person signed in at Example North")).toBeDefined();
  await user.click(ipad.getByRole("button", { name: /Pat E\./ }));
  expect(ipad.getByText("Seeing Workshop")).toBeDefined();
  await user.click(ipad.getByRole("button", { name: "Sign me out" }));
  expect(ipad.getByText("Goodbye, Pat E.")).toBeDefined();
});

test("types on the iPad's keyboard, which comes up for a box and goes away again", async () => {
  const user = userEvent.setup();
  tryingIt({
    ...config,
    buttons: config.buttons.map((button) =>
      button.type === "CHECK_IN"
        ? {
            ...button,
            fields: [
              question(10, "FULL_NAME", "What's your name?"),
              question(11, "EMAIL", "Your email?", false),
              question(13, "PHONE", "Your mobile?", false),
              question(12, "HOST", "Who are you here to see?"),
            ],
          }
        : button,
    ),
  });
  const ipad = within(await kiosk());
  const keyboard = () => ipad.queryByRole("group", { name: "Keyboard" });
  const tap = async (...keys: string[]) => {
    for (const key of keys) {
      const shown = keyboard();
      if (shown === null) throw new Error("The keyboard isn't up");
      // Shift and the page keys come in twos, as on the iPad.
      const [first] = within(shown).getAllByRole("button", { name: key });
      if (first === undefined) throw new Error(`No ${key} key`);
      await user.click(first);
    }
  };

  await user.click(ipad.getByRole("button", { name: "Tap to sign in" }));
  await user.click(ipad.getByRole("button", { name: /Here for a meeting/ }));

  // Up as the question opens, its box focused; a name's words start with
  // a capital by themselves.
  const name = ipad.getByRole<HTMLInputElement>("textbox", {
    name: "What's your name?",
  });
  expect(document.activeElement).toBe(name);
  expect(keyboard()).not.toBeNull();
  await tap("P", "a", "t", "Space", "E", "x", "z", "Delete");
  expect(name.value).toBe("Pat Ex");
  expect(document.activeElement).toBe(name);

  // Hidden, and back when the box is tapped; typed into at the caret.
  await tap("Hide keyboard");
  expect(keyboard()).toBeNull();
  await user.click(name);
  expect(keyboard()).not.toBeNull();
  name.setSelectionRange(3, 3);
  await tap("Shift", "J");
  expect(name.value).toBe("PatJ Ex");
  await tap("Delete");
  name.setSelectionRange(name.value.length, name.value.length);
  await tap("a", "m", "p", "l", "e");
  expect(name.value).toBe("Pat Example");

  // Return does what Next does.
  await tap("next");
  expect(ipad.getByText("Step 2 of 4")).toBeDefined();

  // An email address: @ and . beside the space bar, and no capitals.
  const email = ipad.getByRole<HTMLInputElement>("textbox", {
    name: "Your email?",
  });
  await tap("p", "@", "e", ".", "o");
  expect(email.value).toBe("p@e.o");
  await tap(".?123");
  await tap("1", "ABC", "x");
  expect(email.value).toBe("p@e.o1x");
  await user.clear(email);
  await user.click(ipad.getByRole("button", { name: "Skip" }));

  // A phone number opens on the numbers.
  expect(ipad.getByText("Step 3 of 4")).toBeDefined();
  await tap("0", "4");
  expect(
    ipad.getByRole<HTMLInputElement>("textbox", { name: "Your mobile?" }).value,
  ).toBe("04");
  await tap("Delete", "Delete", "next");

  // A search: its return key puts the keyboard away.
  const search = ipad.getByRole<HTMLInputElement>("searchbox", {
    name: "Who are you here to see?",
  });
  await tap("S", "a", "m");
  expect(search.value).toBe("Sam");
  await tap("search");
  expect(keyboard()).toBeNull();
  await user.click(await ipad.findByRole("button", { name: /Sam Example/ }));
  await user.click(ipad.getByRole("button", { name: "Done" }));

  // Signing out, it's up only once the search is tapped.
  await user.click(ipad.getByRole("button", { name: "Leaving? Sign out" }));
  expect(keyboard()).toBeNull();
  await user.click(ipad.getByRole("searchbox", { name: "Search by name" }));
  expect(keyboard()).not.toBeNull();
  await tap("X");
  expect(ipad.queryByRole("button", { name: /Pat E\./ })).toBeNull();
  await tap("Delete");
  expect(ipad.getByRole("button", { name: /Pat E\./ })).toBeDefined();
});
