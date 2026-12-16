import { describe, expect, test } from "vitest";
import {
  type ButtonFieldInput,
  type ButtonInput,
  buttonProblems,
  SaveButtonRequest,
} from "./index.js";

// Brief 2's D1: the rules a whole button must meet (section 4), as one
// function giving every rule broken. Each case starts from a button that
// meets them all and breaks one. Every name here is invented.

const question = (
  type: ButtonFieldInput["type"],
  extra: Partial<ButtonFieldInput> = {},
): ButtonFieldInput => ({
  type,
  title: `The ${type} question`,
  placeholder: null,
  required: true,
  isActive: true,
  ...extra,
});

const base = {
  internalName: "Visitor",
  label: "Visiting someone",
  description: "Find the person you're seeing",
  iconPreset: null,
  hostScope: null,
  defaultVisitMinutes: null,
  thanksHeader: "Thanks",
  thanksBody: "Please take a seat.",
  returningVisitors: false,
  deliveryDirections: null,
  fields: [],
  couriers: [],
  recipients: [],
} satisfies Omit<ButtonInput, "type">;

const good: Record<ButtonInput["type"], ButtonInput> = {
  CHECK_IN: {
    ...base,
    type: "CHECK_IN",
    hostScope: "BOTH",
    returningVisitors: true,
    fields: [
      question("EMAIL"),
      question("FULL_NAME"),
      question("HOST"),
      question("CHOICE", { options: ["Yes", "No"] }),
      question("TEXT"),
      question("TEXT"),
    ],
    recipients: [{ kind: "PERSON", personId: 1, role: "FALLBACK" }],
  },
  NOTIFY: {
    ...base,
    type: "NOTIFY",
    fields: [question("FULL_NAME"), question("COMPANY", { required: false })],
    recipients: [
      { kind: "PERSON", personId: 1, role: "RECIPIENT" },
      { kind: "PERSON", personId: 1, role: "FALLBACK" },
    ],
  },
  DELIVERY: {
    ...base,
    type: "DELIVERY",
    fields: [question("FULL_NAME"), question("COURIER")],
    couriers: [
      { name: "Example Freight", routing: "DISPATCH", isActive: true },
      { id: 4, name: "Example Food", routing: "RECIPIENT", isActive: false },
    ],
    recipients: [{ kind: "PERSON", personId: 2, role: "RECIPIENT" }],
    deliveryDirections: "Drive round to the back.",
  },
  SIGN_OUT: {
    ...base,
    type: "SIGN_OUT",
    description: null,
  },
};

const rulesOf = (button: ButtonInput) =>
  buttonProblems(button).map(({ path, rule }) => ({ path, rule }));

test.each(Object.values(good))("a good $type button breaks no rule", (b) => {
  expect(buttonProblems(b)).toEqual([]);
});

test("a delivery needn't ask the driver's name, but one it asks is required (D87)", () => {
  expect(rulesOf({ ...good.DELIVERY, fields: [question("COURIER")] })).toEqual(
    [],
  );
  expect(
    rulesOf({
      ...good.DELIVERY,
      fields: [question("FULL_NAME", { required: false }), question("COURIER")],
    }),
  ).toEqual([{ path: ["fields", 0, "required"], rule: "full_name_required" }]);
});

test("a delivery asks who it's for after the courier, both required (lead 8)", () => {
  expect(
    rulesOf({
      ...good.DELIVERY,
      hostScope: "BOTH",
      fields: [question("COURIER"), question("TEXT"), question("HOST")],
      couriers: good.DELIVERY.couriers.map((c) => ({ ...c, isActive: true })),
    }),
  ).toEqual([]);
});

// [the rule, a button breaking only it, where it's broken]
const cases: [string, ButtonInput, (string | number)[]][] = [
  // CHECK_IN
  [
    "check_in_needs_host_scope",
    { ...good.CHECK_IN, hostScope: null },
    ["hostScope"],
  ],
  [
    "check_in_needs_host_question",
    {
      ...good.CHECK_IN,
      fields: good.CHECK_IN.fields.filter((f) => f.type !== "HOST"),
    },
    ["fields"],
  ],
  [
    "host_scope_only_on_check_in_or_delivery",
    { ...good.NOTIFY, hostScope: "PEOPLE" },
    ["hostScope"],
  ],
  [
    "host_question_only_on_check_in_or_delivery",
    { ...good.NOTIFY, fields: [...good.NOTIFY.fields, question("HOST")] },
    ["fields", 2, "type"],
  ],
  // DELIVERY
  [
    "host_question_needs_scope",
    {
      ...good.DELIVERY,
      fields: [...good.DELIVERY.fields, question("HOST")],
    },
    ["hostScope"],
  ],
  [
    "recipient_courier_needs_host_question",
    {
      ...good.DELIVERY,
      couriers: good.DELIVERY.couriers.map((c) => ({ ...c, isActive: true })),
    },
    ["fields"],
  ],
  [
    "courier_required",
    {
      ...good.DELIVERY,
      fields: [question("FULL_NAME"), question("COURIER", { required: false })],
    },
    ["fields", 1, "required"],
  ],
  [
    "delivery_host_required",
    {
      ...good.DELIVERY,
      hostScope: "PEOPLE",
      fields: [
        question("FULL_NAME"),
        question("COURIER"),
        question("HOST", { required: false }),
      ],
    },
    ["fields", 2, "required"],
  ],
  [
    "host_comes_after_courier",
    {
      ...good.DELIVERY,
      hostScope: "PEOPLE",
      fields: [question("FULL_NAME"), question("HOST"), question("COURIER")],
    },
    ["fields", 1, "type"],
  ],
  [
    "delivery_needs_courier_question",
    { ...good.DELIVERY, fields: [question("FULL_NAME")] },
    ["fields"],
  ],
  [
    "delivery_needs_a_courier",
    {
      ...good.DELIVERY,
      couriers: good.DELIVERY.couriers.map((c) => ({ ...c, isActive: false })),
    },
    ["couriers"],
  ],
  [
    "courier_question_only_on_delivery",
    { ...good.NOTIFY, fields: [...good.NOTIFY.fields, question("COURIER")] },
    ["fields", 2, "type"],
  ],
  [
    "couriers_only_on_delivery",
    { ...good.NOTIFY, couriers: good.DELIVERY.couriers },
    ["couriers"],
  ],
  [
    "directions_only_on_delivery",
    { ...good.NOTIFY, deliveryDirections: "Round the back." },
    ["deliveryDirections"],
  ],
  // Someone is told
  [
    "notify_needs_a_recipient",
    {
      ...good.NOTIFY,
      recipients: [{ kind: "PERSON", personId: 1, role: "FALLBACK" }],
    },
    ["recipients"],
  ],
  [
    "dispatch_needs_a_recipient",
    { ...good.DELIVERY, recipients: [] },
    ["recipients"],
  ],
  [
    "recipients_only_on_notify_or_delivery",
    {
      ...good.CHECK_IN,
      recipients: [{ kind: "PERSON", personId: 3, role: "RECIPIENT" }],
    },
    ["recipients", 0, "role"],
  ],
  // SIGN_OUT
  [
    "sign_out_asks_nothing",
    { ...good.SIGN_OUT, fields: [question("TEXT")] },
    ["fields"],
  ],
  [
    "sign_out_asks_nothing",
    { ...good.SIGN_OUT, returningVisitors: true },
    ["returningVisitors"],
  ],
  [
    "sign_out_tells_nobody",
    {
      ...good.SIGN_OUT,
      recipients: [{ kind: "PERSON", personId: 1, role: "FALLBACK" }],
    },
    ["recipients", 0, "role"],
  ],
  // Every other button
  [
    "description_required",
    { ...good.NOTIFY, description: null },
    ["description"],
  ],
  [
    "description_required",
    { ...good.NOTIFY, description: "" },
    ["description"],
  ],
  [
    "needs_full_name_question",
    { ...good.NOTIFY, fields: [question("COMPANY")] },
    ["fields"],
  ],
  [
    "full_name_required",
    {
      ...good.NOTIFY,
      fields: [question("FULL_NAME", { required: false })],
    },
    ["fields", 0, "required"],
  ],
  [
    "returning_visitors_need_email",
    {
      ...good.CHECK_IN,
      fields: good.CHECK_IN.fields.filter((f) => f.type !== "EMAIL"),
    },
    ["returningVisitors"],
  ],
  [
    "email_comes_first",
    {
      ...good.CHECK_IN,
      fields: [question("FULL_NAME"), question("EMAIL"), question("HOST")],
    },
    ["fields", 1, "type"],
  ],
  // Each question
  [
    "choice_needs_two_options",
    {
      ...good.NOTIFY,
      fields: [
        ...good.NOTIFY.fields,
        question("CHOICE", { options: ["Only one"] }),
      ],
    },
    ["fields", 2, "options"],
  ],
  [
    "choice_needs_two_options",
    { ...good.NOTIFY, fields: [...good.NOTIFY.fields, question("CHOICE")] },
    ["fields", 2, "options"],
  ],
  [
    "options_only_on_choice",
    {
      ...good.NOTIFY,
      fields: [...good.NOTIFY.fields, question("TEXT", { options: [] })],
    },
    ["fields", 2, "options"],
  ],
  [
    "question_asked_twice",
    {
      ...good.NOTIFY,
      fields: [...good.NOTIFY.fields, question("COMPANY")],
    },
    ["fields", 2, "type"],
  ],
  // Each id and person once
  [
    "listed_twice",
    {
      ...good.NOTIFY,
      fields: [
        question("FULL_NAME", { id: 7 }),
        question("COMPANY", { id: 7, required: false }),
      ],
    },
    ["fields", 1, "id"],
  ],
  [
    "listed_twice",
    {
      ...good.DELIVERY,
      couriers: [
        { id: 4, name: "Example Freight", routing: "DISPATCH", isActive: true },
        { id: 4, name: "Example Food", routing: "DISPATCH", isActive: true },
      ],
    },
    ["couriers", 1, "id"],
  ],
  [
    "listed_twice",
    {
      ...good.NOTIFY,
      recipients: [
        { kind: "PERSON", personId: 1, role: "RECIPIENT" },
        { kind: "PERSON", personId: 1, role: "RECIPIENT" },
      ],
    },
    ["recipients", 1],
  ],
];

describe("each rule, broken alone, is the only one named", () => {
  test.each(cases)("%s (%#)", (rule, button, path) => {
    expect(rulesOf(button)).toEqual([{ path, rule }]);
  });

  test("every rule has a case", () => {
    const named = new Set(cases.map(([rule]) => rule));
    const source = buttonProblems.toString();
    const inSource = new Set(
      [...source.matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)].map((m) => m[1]),
    );
    expect(inSource.size).toBe(28);
    expect([...inSource].filter((rule) => !named.has(rule ?? ""))).toEqual([]);
  });
});

test("names every rule broken at once, each with a sentence", () => {
  const problems = buttonProblems({
    ...good.CHECK_IN,
    description: null,
    hostScope: null,
    fields: [question("FULL_NAME", { required: false })],
  });
  expect(problems.map((p) => p.rule)).toEqual([
    "check_in_needs_host_scope",
    "check_in_needs_host_question",
    "description_required",
    "full_name_required",
    "returning_visitors_need_email",
  ]);
  for (const { message } of problems) expect(message).toMatch(/^[A-Z].+\.$/);
});

// D67: a question that's switched off stays on the button but isn't asked,
// so it counts for no rule about what the button asks.
describe("recipients of each kind (D85)", () => {
  test("a person, a department's managers and a job title can all be listed", () => {
    expect(
      rulesOf({
        ...good.NOTIFY,
        recipients: [
          { kind: "PERSON", personId: 7, role: "RECIPIENT" },
          { kind: "DEPARTMENT_MANAGERS", departmentId: 7, role: "RECIPIENT" },
          { kind: "JOB_TITLE", jobTitle: "Driver", role: "RECIPIENT" },
          { kind: "JOB_TITLE", jobTitle: "Driver", role: "FALLBACK" },
        ],
      }),
    ).toEqual([]);
  });

  test("a department or job title only once in a role, a job title ignoring case", () => {
    expect(
      rulesOf({
        ...good.NOTIFY,
        recipients: [
          { kind: "DEPARTMENT_MANAGERS", departmentId: 7, role: "RECIPIENT" },
          { kind: "DEPARTMENT_MANAGERS", departmentId: 7, role: "RECIPIENT" },
          { kind: "JOB_TITLE", jobTitle: "Driver", role: "RECIPIENT" },
          { kind: "JOB_TITLE", jobTitle: "DRIVER", role: "RECIPIENT" },
        ],
      }),
    ).toEqual([
      { path: ["recipients", 1], rule: "listed_twice" },
      { path: ["recipients", 3], rule: "listed_twice" },
    ]);
  });

  test("any kind counts as someone to tell", () => {
    for (const recipient of [
      { kind: "DEPARTMENT_MANAGERS", departmentId: 7, role: "RECIPIENT" },
      { kind: "JOB_TITLE", jobTitle: "Dispatch Officer", role: "RECIPIENT" },
    ] as const) {
      expect(rulesOf({ ...good.DELIVERY, recipients: [recipient] })).toEqual(
        [],
      );
    }
  });

  test("a request names each recipient's kind, and only the field that kind takes", () => {
    for (const recipient of [
      { personId: 1, role: "RECIPIENT" },
      { kind: "TEAM", personId: 1, role: "RECIPIENT" },
      { kind: "PERSON", departmentId: 1, role: "RECIPIENT" },
      { kind: "JOB_TITLE", jobTitle: "", role: "RECIPIENT" },
      { kind: "JOB_TITLE", jobTitle: "Driver", personId: 1, role: "RECIPIENT" },
    ]) {
      expect(
        SaveButtonRequest.safeParse({ ...good.NOTIFY, recipients: [recipient] })
          .success,
      ).toBe(false);
    }
  });
});

describe("a switched-off question", () => {
  const off = { isActive: false };

  test("doesn't count as the button's full name question", () => {
    expect(
      rulesOf({
        ...good.NOTIFY,
        fields: [question("FULL_NAME", off), question("COMPANY")],
      }),
    ).toEqual([{ path: ["fields"], rule: "needs_full_name_question" }]);
  });

  test("can repeat one that's on, or sit before the email question", () => {
    expect(
      rulesOf({
        ...good.CHECK_IN,
        fields: [
          question("FULL_NAME", { ...off, required: false }),
          question("EMAIL"),
          question("FULL_NAME"),
          question("HOST"),
          question("HOST", off),
        ],
      }),
    ).toEqual([]);
  });

  test("can be of a type the button can't ask, until it's switched on", () => {
    const fields = [question("FULL_NAME"), question("HOST", off)];
    expect(rulesOf({ ...good.NOTIFY, fields })).toEqual([]);
    expect(
      rulesOf({ ...good.SIGN_OUT, fields: [question("TEXT", off)] }),
    ).toEqual([]);
  });

  test("still has its own shape checked", () => {
    expect(
      rulesOf({
        ...good.NOTIFY,
        fields: [
          question("FULL_NAME"),
          question("CHOICE", { ...off, options: ["Yes"] }),
        ],
      }),
    ).toEqual([
      { path: ["fields", 1, "options"], rule: "choice_needs_two_options" },
    ]);
  });

  test("is on when a request leaves the switch out", () => {
    const sent = {
      ...good.NOTIFY,
      fields: good.NOTIFY.fields.map((field) => {
        const left: Partial<ButtonFieldInput> = { ...field };
        delete left.isActive;
        return left;
      }),
    };
    expect(
      SaveButtonRequest.parse(sent).fields.map((field) => field.isActive),
    ).toEqual([true, true]);
  });
});

describe("SaveButtonRequest", () => {
  test("accepts a good button, trimming its text", () => {
    const saved = SaveButtonRequest.parse({
      ...good.NOTIFY,
      label: "  I need help  ",
    });
    expect(saved.label).toBe("I need help");
  });

  test("refuses a button breaking a rule, naming the rule and the field", () => {
    const result = SaveButtonRequest.safeParse({
      ...good.NOTIFY,
      description: null,
    });
    expect(result.error?.issues).toMatchObject([
      {
        code: "custom",
        path: ["description"],
        params: { rule: "description_required" },
      },
    ]);
  });

  test("names a text problem and a rule together", () => {
    const result = SaveButtonRequest.safeParse({
      ...good.NOTIFY,
      label: "a".repeat(41),
      recipients: [],
    });
    expect(result.error?.issues.map((i) => [i.path.join("."), i.code])).toEqual(
      [
        ["label", "too_big"],
        ["recipients", "custom"],
      ],
    );
  });

  test("refuses a field it doesn't take, such as a colour (D61)", () => {
    const result = SaveButtonRequest.safeParse({
      ...good.NOTIFY,
      colours: { background: "#000000" },
    });
    expect(result.error?.issues[0]?.code).toBe("unrecognized_keys");
  });
});
