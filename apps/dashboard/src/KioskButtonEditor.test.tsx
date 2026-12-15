import type { ButtonInput, Me } from "@nextreception/contract";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { aButton, onKiosk } from "./test/buttons.js";
import {
  type FakeAnswer,
  choose,
  chosenIn,
  fakeApi,
  ok,
  renderAt,
} from "./test/render.js";
import { aSite, previewOf } from "./test/sites.js";
import { someWarnings } from "./test/warnings.js";

// Kiosk setup's button editor (brief 5, G2): a button's settings, its
// questions in order and its Thanks screen, saved whole; a new button
// added; a button deleted; and leaving with changes unsaved. Invented
// organisation, sites and buttons.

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
const meetings = aButton({
  id: 1,
  label: "Here for a meeting",
  fields: [
    {
      id: 11,
      type: "FULL_NAME",
      title: "What's your full name?",
      placeholder: "Sam Example",
      required: true,
      isActive: true,
    },
    {
      id: 12,
      type: "HOST",
      title: "Who are you here to see?",
      placeholder: null,
      required: true,
      isActive: true,
    },
    {
      id: 13,
      type: "CHOICE",
      title: "How did you get here?",
      placeholder: null,
      required: false,
      options: ["Car", "Bus"],
      isActive: true,
    },
  ],
});
const signOut = aButton({
  id: 4,
  type: "SIGN_OUT",
  label: "Sign out",
  internalName: "Sign out",
  description: null,
  iconPreset: "SIGN_OUT",
  hostScope: null,
  position: 1,
});

const refusal = (
  message: string,
  details: { path: string; rule: string }[],
): FakeAnswer => ({
  status: 400,
  body: {
    error: { code: "bad_request", message, requestId: "req-1", details },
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
    "/api/sites/1": ok(site),
    "/api/sites/1/buttons": ok({ buttons: [meetings, signOut] }),
    "/api/buttons/1": ok(meetings),
    "/api/buttons/4": ok(signOut),
    "/api/sites/1/kiosk-config": ok({
      ...previewOf(site),
      buttons: [meetings, signOut].map(onKiosk),
    }),
    ...answers,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-14T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const editor = (name: string) => screen.findByRole("form", { name });
const textbox = (name: string, within_: HTMLElement) =>
  within(within_).getByRole<HTMLInputElement>("textbox", { name });
const question = (name: string) => screen.getByRole("listitem", { name });
// The body of the last request made as `call` ("PUT /api/buttons/1").
function sent(asked: string[], call: string): ButtonInput {
  const last = asked.filter((a) => a.startsWith(`${call} `)).at(-1);
  if (last === undefined) throw new Error(`${call} wasn't asked for`);
  return JSON.parse(last.slice(call.length + 1)) as ButtonInput;
}

test("opens a button from the list, and saves it whole", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, {
    "PUT /api/buttons/1": ok({ ...meetings, label: "Meeting someone" }),
  });
  renderAt("/kiosk/buttons");

  await user.click(
    await screen.findByRole("link", { name: "Here for a meeting" }),
  );
  const form = await editor("Edit Here for a meeting");
  expect(window.location.pathname).toBe("/kiosk/buttons/1");
  expect(window.location.search).toBe("?site=1");
  expect(
    screen.getByRole("link", { name: "Buttons" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(textbox("Label on the kiosk", form).value).toBe("Here for a meeting");
  expect(
    within(form)
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual([
    "Question 1: What's your full name?",
    "Question 2: Who are you here to see?",
    "Question 3: How did you get here?",
  ]);
  expect(
    within(form).getByRole<HTMLButtonElement>("button", { name: "Save" })
      .disabled,
  ).toBe(true);

  const label = textbox("Label on the kiosk", form);
  await user.clear(label);
  await user.type(label, "Meeting someone");
  // The preview shows the tile as it's typed, marked.
  const preview = await screen.findByRole("img", {
    name: "The button screen, in the light theme",
  });
  await waitFor(() => {
    expect(
      preview.querySelector('[aria-current="true"]')?.textContent,
    ).toContain("Meeting someone");
  });

  const answers = within(
    question("Question 3: How did you get here?"),
  ).getByRole<HTMLTextAreaElement>("textbox", {
    name: "Answers to pick from",
  });
  await user.type(answers, "{Enter}Walked");
  await user.click(within(form).getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/1 "))).toBe(true);
  });
  const body = sent(asked, "PUT /api/buttons/1");
  expect(body.label).toBe("Meeting someone");
  expect(body.hostScope).toBe("PEOPLE");
  expect(body.fields.map((f) => f.id)).toEqual([11, 12, 13]);
  expect(body.fields[2]?.options).toEqual(["Car", "Bus", "Walked"]);
  expect(body.recipients).toEqual([]);
  await waitFor(() => {
    expect(
      within(form).getByRole<HTMLButtonElement>("button", { name: "Save" })
        .disabled,
    ).toBe(true);
  });
});

test("puts a refusal against the question it names, and the rest above", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, {
    "PUT /api/buttons/1": refusal("A choice needs at least two answers.", [
      { path: "fields[2].options", rule: "choice_needs_two_options" },
      { path: "couriers", rule: "couriers_only_on_delivery" },
    ]),
  });
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");

  const answers = within(
    question("Question 3: How did you get here?"),
  ).getByRole("textbox", { name: "Answers to pick from" });
  await user.clear(answers);
  await user.type(answers, "Car");
  await user.click(within(form).getByRole("button", { name: "Save" }));

  expect(
    await within(question("Question 3: How did you get here?")).findByText(
      "A choice needs at least two answers.",
    ),
  ).toBeDefined();
  expect(sent(asked, "PUT /api/buttons/1").fields[2]?.options).toEqual(["Car"]);
  expect(
    screen.getByText(
      "Something this form doesn't show needs changing too. If it keeps happening, tell an admin.",
    ),
  ).toBeDefined();
});

test("says what's left blank, in words, without sending it", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin);
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");

  await user.clear(
    textbox("Question", question("Question 3: How did you get here?")),
  );
  await user.clear(textbox("Thanks heading", form));
  await user.click(within(form).getByRole("button", { name: "Save" }));

  expect(
    within(question("Question 3: Choice")).getByText("Write the question."),
  ).toBeDefined();
  expect(within(form).getByText("This needs changing too.")).toBeDefined();
  expect(
    within(form).getByText("Not saved: change what's marked above."),
  ).toBeDefined();
  expect(asked.some((a) => a.startsWith("PUT "))).toBe(false);
});

test("adds, moves, turns off and removes questions", async () => {
  const user = userEvent.setup();
  const asked = signedInAs(admin, {
    "PUT /api/buttons/1": ok(meetings),
  });
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");

  await user.click(within(form).getByRole("button", { name: "Add question" }));
  const offered = (await screen.findAllByRole("menuitem")).map((item) =>
    item.textContent.trim(),
  );
  // Full name and the person are asked once, and a sign-in button has no
  // courier.
  expect(offered).not.toContain("Full name");
  expect(offered).not.toContain("Person or department");
  expect(offered).not.toContain("Courier");
  expect(offered).toContain("Choice");
  await user.click(screen.getByRole("menuitem", { name: "Company" }));

  const company = question("Question 4: Which company are you with?");
  await user.click(
    within(company).getByRole("button", {
      name: "Move Which company are you with? up",
    }),
  );
  await user.click(
    within(question("Question 2: Who are you here to see?")).getByRole(
      "button",
      { name: "Move Who are you here to see? down" },
    ),
  );
  await user.click(
    within(question("Question 4: How did you get here?")).getByRole("button", {
      name: "Remove How did you get here?",
    }),
  );
  await user.click(
    within(question("Question 2: Which company are you with?")).getByRole(
      "checkbox",
      { name: "Ask it" },
    ),
  );
  expect(
    within(question("Question 2: Which company are you with?")).getByText(
      "Not asked",
    ),
  ).toBeDefined();
  await user.click(within(form).getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(asked.some((a) => a.startsWith("PUT /api/buttons/1 "))).toBe(true);
  });
  expect(
    sent(asked, "PUT /api/buttons/1").fields.map((f) => [
      f.id ?? "new",
      f.type,
      f.isActive,
    ]),
  ).toEqual([
    [11, "FULL_NAME", true],
    ["new", "COMPANY", false],
    [12, "HOST", true],
  ]);
});

// The preview of a question's screen (Luke, 15 Dec)

const previewSection = () => screen.getByRole("region", { name: "Preview" });
const shownScreen = () => within(previewSection()).getByRole("img");
const shownCards = () =>
  within(screen.getByRole("form"))
    .getAllByRole("listitem")
    .filter((item) => item.getAttribute("aria-current") === "true")
    .map((item) => item.getAttribute("aria-label"));

test("a question's card shows its screen in the preview, as it's changed", async () => {
  const user = userEvent.setup();
  signedInAs(admin);
  renderAt("/kiosk/buttons/1?site=1");
  await editor("Edit Here for a meeting");
  expect(
    await within(previewSection()).findByRole("img", {
      name: "The button screen, in the light theme",
    }),
  ).toBeDefined();

  await user.click(question("Question 1: What's your full name?"));
  expect(shownScreen().getAttribute("aria-label")).toBe(
    "The screen for question 1, in the light theme",
  );
  expect(
    within(shownScreen()).getByText("What's your full name?"),
  ).toBeDefined();
  expect(within(shownScreen()).getByText("Sam Example")).toBeDefined();
  expect(within(shownScreen()).getByText("Step 1 of 3")).toBeDefined();
  expect(shownCards()).toEqual(["Question 1: What's your full name?"]);

  // Typing in a card shows it too, and the screen follows what's typed.
  const choice = question("Question 3: How did you get here?");
  await user.type(textbox("Answers to pick from", choice), "\nTrain");
  expect(shownScreen().getAttribute("aria-label")).toBe(
    "The screen for question 3, in the light theme",
  );
  expect(
    within(shownScreen())
      .getAllByText(/^(Car|Bus|Train)$/)
      .map((answer) => answer.textContent),
  ).toEqual(["Car", "Bus", "Train"]);
  expect(chosenIn("Screen", previewSection())).toBe(
    "Question 3: How did you get here?",
  );

  // A question not asked has no step, and the preview says so.
  await user.click(within(choice).getByRole("checkbox", { name: "Ask it" }));
  expect(within(shownScreen()).queryByText(/^Step /)).toBeNull();
  expect(
    within(previewSection()).getByText(
      "Question 3 is off, so visitors aren't asked it. It's shown to see how it looks.",
    ),
  ).toBeDefined();

  // The menu goes back to the button screen.
  await choose(user, "Screen", "Button screen", previewSection());
  expect(shownScreen().getAttribute("aria-label")).toBe(
    "The button screen, in the light theme",
  );
  expect(shownCards()).toEqual([]);
});

test("a question added shows at once, and removing it shows the button screen", async () => {
  const user = userEvent.setup();
  signedInAs(admin);
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");
  await within(previewSection()).findByRole("img");

  await user.click(within(form).getByRole("button", { name: "Add question" }));
  await user.click(await screen.findByRole("menuitem", { name: "Company" }));
  expect(shownScreen().getAttribute("aria-label")).toBe(
    "The screen for question 4, in the light theme",
  );
  expect(
    within(shownScreen()).getByText("Which company are you with?"),
  ).toBeDefined();
  expect(within(shownScreen()).getByText("Step 4 of 4")).toBeDefined();

  // Removing another question leaves it shown.
  await user.click(
    within(question("Question 1: What's your full name?")).getByRole("button", {
      name: "Remove What's your full name?",
    }),
  );
  expect(shownScreen().getAttribute("aria-label")).toBe(
    "The screen for question 3, in the light theme",
  );
  expect(within(shownScreen()).getByText("Step 3 of 3")).toBeDefined();

  await user.click(
    within(question("Question 3: Which company are you with?")).getByRole(
      "button",
      { name: "Remove Which company are you with?" },
    ),
  );
  expect(shownScreen().getAttribute("aria-label")).toBe(
    "The button screen, in the light theme",
  );
});

test("who they're here to see shows the search for who can be picked", async () => {
  const user = userEvent.setup();
  signedInAs(admin);
  renderAt("/kiosk/buttons/1?site=1");
  await editor("Edit Here for a meeting");
  await within(previewSection()).findByRole("img");

  await user.click(question("Question 2: Who are you here to see?"));
  expect(within(shownScreen()).getByText("Type a name")).toBeDefined();
});

test("adds a sign-in button, then opens it", async () => {
  const user = userEvent.setup();
  const added = aButton({
    id: 9,
    label: "Interview",
    internalName: "Interviews",
  });
  const asked = signedInAs(admin, {
    "POST /api/sites/1/buttons": { status: 201, body: added },
    "/api/buttons/9": ok(added),
  });
  renderAt("/kiosk/buttons?site=1");

  await user.click(await screen.findByRole("button", { name: "Add button" }));
  const types = (await screen.findAllByRole("menuitem")).map((item) =>
    item.textContent.trim(),
  );
  // The site has its sign-out button.
  expect(types).toEqual(["Sign in", "Notify only", "Delivery"]);
  await user.click(screen.getByRole("menuitem", { name: "Sign in" }));

  const form = await editor("New button");
  expect(
    within(form).getByRole("heading", { name: "New sign-in button" }),
  ).toBeDefined();
  expect(window.location.pathname).toBe("/kiosk/buttons/new");
  expect(new URLSearchParams(window.location.search).get("type")).toBe(
    "CHECK_IN",
  );
  expect(
    within(form)
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual([
    "Question 1: What's your full name?",
    "Question 2: Who are you here to see?",
  ]);
  await user.type(textbox("Label on the kiosk", form), "Interview");
  await user.type(textbox("Description", form), "Here for a job interview");
  await user.type(textbox("Name in the visit log", form), "Interviews");
  await choose(user, "Icon", "Briefcase");
  await user.type(textbox("Thanks heading", form), "Thanks");
  await user.type(textbox("Thanks message", form), "Take a seat.");
  await user.click(within(form).getByRole("button", { name: "Add button" }));

  await editor("Edit Interview");
  expect(window.location.pathname).toBe("/kiosk/buttons/9");
  expect(window.location.search).toBe("?site=1");
  const body = sent(asked, "POST /api/sites/1/buttons");
  expect(body).toMatchObject({
    type: "CHECK_IN",
    label: "Interview",
    iconPreset: "BRIEFCASE",
    hostScope: "PEOPLE",
    defaultVisitMinutes: null,
    couriers: [],
    recipients: [],
  });
  expect(body.fields.map((f) => f.type)).toEqual(["FULL_NAME", "HOST"]);
  // Nothing asked about leaving: it was saved.
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("shows a sign-out button without questions", async () => {
  signedInAs(admin);
  renderAt("/kiosk/buttons/4?site=1");
  const form = await editor("Edit Sign out");

  expect(
    within(form).getByText(
      "A sign-out button asks nothing: visitors pick their name from who is signed in.",
    ),
  ).toBeDefined();
  expect(
    within(form).queryByRole("button", { name: "Add question" }),
  ).toBeNull();
  expect(
    within(form).queryByRole("checkbox", {
      name: "Recognise returning visitors",
    }),
  ).toBeNull();
});

test("deletes a button once confirmed, or says why it can't", async () => {
  const user = userEvent.setup();
  const answers: Record<string, FakeAnswer> = {
    "/api/me": ok(admin),
    "/api/organisation": ok({
      name: "Example Health",
      logoUrl: null,
      signOutUrl: null,
    }),
    "/api/sites/1": ok(site),
    "/api/sites/1/buttons": ok({ buttons: [meetings, signOut] }),
    "/api/buttons/1": ok(meetings),
    "/api/buttons/4": ok(signOut),
    "/api/sites/1/kiosk-config": ok(previewOf(site)),
    "DELETE /api/buttons/4": {
      status: 409,
      body: {
        error: {
          code: "conflict",
          message:
            "Visitors need a way to sign out. Show the sign-out button on the home screen first.",
          requestId: "req-2",
        },
      },
    },
    "DELETE /api/buttons/1": { status: 204 },
  };
  const asked = fakeApi(answers);
  renderAt("/kiosk/buttons/4?site=1");

  let form = await editor("Edit Sign out");
  await user.click(within(form).getByRole("button", { name: "Delete button" }));
  let dialog = await screen.findByRole("dialog", {
    name: 'Delete "Sign out"?',
  });
  await user.click(
    within(dialog).getByRole("button", { name: "Delete button" }),
  );
  expect(
    await screen.findByText(
      "Visitors need a way to sign out. Show the sign-out button on the home screen first.",
    ),
  ).toBeDefined();
  expect(window.location.pathname).toBe("/kiosk/buttons/4");

  await user.click(screen.getByRole("link", { name: "All buttons" }));
  await screen.findByRole("list", { name: "Buttons, in kiosk order" });
  await user.click(screen.getByRole("link", { name: "Here for a meeting" }));
  form = await editor("Edit Here for a meeting");
  await user.click(within(form).getByRole("button", { name: "Delete button" }));
  dialog = await screen.findByRole("dialog", {
    name: 'Delete "Here for a meeting"?',
  });
  answers["/api/sites/1/buttons"] = ok({ buttons: [signOut] });
  await user.click(
    within(dialog).getByRole("button", { name: "Delete button" }),
  );

  await waitFor(() => {
    expect(window.location.pathname).toBe("/kiosk/buttons");
  });
  expect(window.location.search).toBe("?site=1");
  expect(asked).toContain("DELETE /api/buttons/1");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("asks before leaving with changes unsaved", async () => {
  const user = userEvent.setup();
  signedInAs(admin);
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");

  // Unchanged, it just goes.
  await user.click(screen.getByRole("link", { name: "All buttons" }));
  await screen.findByRole("list", { name: "Buttons, in kiosk order" });
  await user.click(screen.getByRole("link", { name: "Here for a meeting" }));
  const again = await editor("Edit Here for a meeting");
  expect(again).not.toBe(form);

  await user.type(textbox("Thanks heading", again), "!");
  await user.click(screen.getByRole("link", { name: "All buttons" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Leave without saving?",
  });
  expect(
    within(dialog).getByText("Your changes to this button haven't been saved."),
  ).toBeDefined();
  await user.keyboard("{Escape}");
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(window.location.pathname).toBe("/kiosk/buttons/1");
  expect(textbox("Thanks heading", again).value).toBe(
    "Thanks, you're signed in!",
  );

  await user.click(screen.getByRole("link", { name: "All buttons" }));
  await user.click(
    within(
      await screen.findByRole("dialog", { name: "Leave without saving?" }),
    ).getByRole("button", { name: "Leave" }),
  );
  await screen.findByRole("list", { name: "Buttons, in kiosk order" });
  expect(window.location.pathname).toBe("/kiosk/buttons");
});

test("says so when there's no such button at the site", async () => {
  signedInAs(admin, { "/api/buttons/8": { status: 404 } });
  renderAt("/kiosk/buttons/8?site=1");
  expect(
    await screen.findByText("There's no such button at Example North"),
  ).toBeDefined();
});

test("says when the button as published could reach nobody now", async () => {
  signedInAs(admin, { "/api/routing-warnings": ok(someWarnings()) });
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");

  expect(
    await within(form).findByText("On the iPads now, it could reach nobody"),
  ).toBeDefined();
  expect(
    within(form).getByText(
      "Nobody in its fallback group can be told now, so a visitor whose host can't be told reaches nobody. Add someone who can be told, then publish.",
    ),
  ).toBeDefined();
});

test("a button with no warning says nothing of it", async () => {
  signedInAs(admin, {
    "/api/routing-warnings": ok(
      someWarnings({
        buttons: [
          {
            siteId: 2,
            siteName: "Example South",
            buttonId: 1,
            label: "Here for a meeting",
            problem: "REACHES_NOBODY",
          },
        ],
      }),
    ),
  });
  renderAt("/kiosk/buttons/1?site=1");
  const form = await editor("Edit Here for a meeting");
  await screen.findByText("Some visitors could reach nobody");
  expect(
    within(form).queryByText("On the iPads now, it could reach nobody"),
  ).toBeNull();
});
