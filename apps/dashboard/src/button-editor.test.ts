import {
  type ButtonFieldInput,
  IconPreset,
  buttonProblems,
} from "@nextreception/contract";
import { expect, test } from "vitest";
import {
  ICON_CHOICES,
  blanks,
  jobTitles,
  reachText,
  toldJobTitle,
  toldPerson,
  editorPaths,
  inputOf,
  newQuestion,
  questionsToAdd,
  starter,
  visitLengths,
} from "./button-editor.js";
import { aButton } from "./test/buttons.js";
import { aPerson } from "./test/people.js";

// The button editor's workings (brief 5, G2). Invented buttons.

test("reads a button as it would be saved unchanged", () => {
  const button = aButton({
    fields: [
      {
        id: 3,
        type: "CHOICE",
        title: "How did you get here?",
        placeholder: null,
        required: false,
        options: ["Car", "Bus"],
        isActive: false,
      },
    ],
    recipients: [
      {
        kind: "PERSON",
        role: "FALLBACK",
        person: {
          id: 5,
          name: "Sam Example",
          departmentName: "Facilities",
          locationName: "Example North",
          isActive: true,
        },
      },
      {
        kind: "DEPARTMENT_MANAGERS",
        role: "RECIPIENT",
        department: { id: 6, name: "Facilities", isActive: true },
        managers: [],
      },
      {
        kind: "JOB_TITLE",
        role: "RECIPIENT",
        jobTitle: "Receptionist",
        people: [],
      },
    ],
  });
  const input = inputOf(button);
  expect(input.fields).toEqual([
    {
      id: 3,
      type: "CHOICE",
      title: "How did you get here?",
      placeholder: null,
      required: false,
      options: ["Car", "Bus"],
      isActive: false,
    },
  ]);
  expect(input.recipients).toEqual([
    { kind: "PERSON", personId: 5, role: "FALLBACK" },
    { kind: "DEPARTMENT_MANAGERS", departmentId: 6, role: "RECIPIENT" },
    { kind: "JOB_TITLE", jobTitle: "Receptionist", role: "RECIPIENT" },
  ]);
  expect(input).not.toHaveProperty("id");
  expect(input).not.toHaveProperty("isActive");
});

test("starts each type with what its rules need, but words", () => {
  // Once the admin has written its words.
  const rules = (type: Parameters<typeof starter>[0]) => {
    const button = starter(type);
    return buttonProblems({
      ...button,
      description: button.description === null ? null : "A description",
    }).map((p) => p.path.join("."));
  };
  expect(rules("CHECK_IN")).toEqual([]);
  expect(rules("SIGN_OUT")).toEqual([]);
  // Who's told is the admin's to pick: a notify button, and a delivery
  // button whose courier goes to the people told, need someone.
  expect(rules("NOTIFY")).toEqual(["recipients"]);
  expect(rules("DELIVERY")).toEqual(["recipients"]);
  expect(starter("DELIVERY")).toMatchObject({
    fields: [{ type: "COURIER" }],
    couriers: [{ name: "", routing: "DISPATCH", isActive: true }],
  });
  expect(starter("CHECK_IN").fields.map((f) => f.type)).toEqual([
    "FULL_NAME",
    "HOST",
  ]);
  expect(starter("SIGN_OUT")).toMatchObject({
    description: null,
    iconPreset: "SIGN_OUT",
    fields: [],
  });
});

test("offers each question a button can still ask", () => {
  const asked: ButtonFieldInput[] = [
    newQuestion("FULL_NAME"),
    newQuestion("HOST"),
    newQuestion("TEXT"),
    { ...newQuestion("EMAIL"), isActive: false },
  ];
  const offered = questionsToAdd("CHECK_IN", asked);
  expect(offered).not.toContain("FULL_NAME");
  expect(offered).not.toContain("HOST");
  expect(offered).not.toContain("COURIER");
  // Asked more than once; or kept but not asked.
  expect(offered).toContain("TEXT");
  expect(offered).toContain("EMAIL");
  expect(questionsToAdd("NOTIFY", [])).not.toContain("HOST");
  expect(questionsToAdd("DELIVERY", [])).toEqual(
    expect.arrayContaining(["HOST", "COURIER"]),
  );
  expect(questionsToAdd("SIGN_OUT", [])).toEqual([]);
  expect(newQuestion("CHOICE").options).toEqual([]);
  expect(newQuestion("TEXT")).not.toHaveProperty("options");
});

test("names every icon", () => {
  expect(
    ICON_CHOICES.map((c) => c.value)
      .filter((v) => v !== "")
      .sort(),
  ).toEqual([...IconPreset.options].sort());
});

test("offers visit lengths in words, with a length set elsewhere", () => {
  expect(visitLengths(null).map((l) => l.label)).toEqual([
    "Until the working day ends",
    "15 minutes",
    "30 minutes",
    "1 hour",
    "1 hour 30 minutes",
    "2 hours",
    "3 hours",
    "4 hours",
    "8 hours",
  ]);
  expect(visitLengths(150).map((l) => l.value)).toContain("150");
  expect(visitLengths(150).find((l) => l.value === "150")?.label).toBe(
    "2 hours 30 minutes",
  );
});

test("shows a problem only where the editor has the setting", () => {
  const signIn = editorPaths(starter("CHECK_IN"));
  expect(signIn).toContain("hostScope");
  expect(signIn).toContain("fields[0].placeholder");
  expect(signIn).not.toContain("fields[1].placeholder");
  // Its fallback group, but no couriers.
  expect(signIn).toContain("recipients");
  expect(signIn).not.toContain("couriers");
  const delivery = editorPaths({
    ...starter("DELIVERY"),
    recipients: [
      { kind: "JOB_TITLE", jobTitle: "Receptionist", role: "RECIPIENT" },
    ],
  });
  expect(delivery).toContain("couriers[0].routing");
  expect(delivery).toContain("deliveryDirections");
  expect(delivery).toContain("recipients[0].jobTitle");
  const signOut = editorPaths(starter("SIGN_OUT"));
  expect(signOut).not.toContain("hostScope");
  expect(signOut).not.toContain("fields");
  expect(signOut).not.toContain("recipients");
  expect(signOut).not.toContain("defaultVisitMinutes");
  expect(editorPaths(starter("NOTIFY"))).toContain("defaultVisitMinutes");
});

test("finds what's left blank before it's sent", () => {
  const signIn = { ...starter("CHECK_IN"), label: "Interview" };
  expect(blanks(signIn).map((b) => b.path)).toEqual([
    "description",
    "internalName",
    "thanksHeader",
    "thanksBody",
  ]);
  expect(
    blanks({
      ...starter("SIGN_OUT"),
      label: "Sign out",
      internalName: "Sign out",
      thanksHeader: "Bye",
      thanksBody: "Thanks for visiting.",
    }),
  ).toEqual([]);
  expect(
    blanks({
      ...signIn,
      fields: [{ ...newQuestion("TEXT"), title: "  " }],
    }).map((b) => b.path),
  ).toContain("fields[0].title");
});

test("says who each recipient reaches now", () => {
  const person = (id: number, name: string, isActive = true) => ({
    id,
    name,
    departmentName: "Front office",
    locationName: "Example North",
    isActive,
  });
  expect(reachText(toldPerson(person(1, "Ana Example"), "RECIPIENT"))).toBe("");
  expect(
    reachText(toldPerson(person(1, "Ana Example", false), "RECIPIENT")),
  ).toBe("No longer active in HRT, so not told");
  const told = (reaches: string[]) =>
    reachText(toldJobTitle("Receptionist", reaches, "FALLBACK"));
  expect(told([])).toBe("Reaches nobody here now");
  expect(told(["Ana Example"])).toBe("Reaches Ana Example");
  expect(told(["Ana Example", "Ben Example", "Cal Example"])).toBe(
    "Reaches Ana Example, Ben Example and Cal Example",
  );
  expect(told(["A Example", "B Example", "C Example", "D Example"])).toBe(
    "Reaches 4 people: A Example, B Example and 2 more",
  );
});

test("lists the job titles held by the site's active people, case aside", () => {
  expect(
    jobTitles([
      aPerson({ name: "Ana Example", jobTitle: "Receptionist" }),
      aPerson({ name: "Ben Example", jobTitle: " receptionist" }),
      aPerson({ name: "Cal Example", jobTitle: "Fitter", isActive: false }),
      aPerson({ name: "Dee Example", jobTitle: "" }),
    ]),
  ).toEqual([
    { title: "Receptionist", holders: ["Ana Example", "Ben Example"] },
  ]);
});
