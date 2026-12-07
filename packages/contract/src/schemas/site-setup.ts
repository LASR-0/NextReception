import { z } from "zod";
import {
  BUTTON_LIST_LIMITS,
  ButtonFieldInput,
  ButtonInput,
  buttonProblems,
  CourierInput,
} from "./button.js";
import { DEPARTMENT_CONTACTS_MAX } from "./department.js";
import { RecipientRole } from "./kiosk-enums.js";
import { plainText } from "./shared.js";
import { SiteSettingsInput } from "./site.js";

// The setup file (brief 2, F2): one site's whole setup, as the export and
// import scripts (D43, F3) write and read it, and as Publish stores it
// (D59). Readable and written by hand if need be: people by email
// (question 3) and departments by name, each resolved at import, where an
// unknown or ambiguous one refuses the whole file. Ids are kept where the
// file has them, so an export imported back changes nothing (brief 3's
// answers will point at question ids); without one, a button, question or
// courier is new. Not part of the HTTP contract, so not in openapi.json.

// The file's own format, raised if the file changes shape.
export const SITE_SETUP_FORMAT = 1;

// The most buttons a site can have (as a reorder takes).
export const SITE_BUTTONS_MAX = 100;

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ error: "This isn't an email address." }));

export const SetupRecipient = z.strictObject({
  email: Email,
  role: RecipientRole,
});
export type SetupRecipient = z.infer<typeof SetupRecipient>;

const id = z.number().int().positive();

export const SetupButton = ButtonInput.extend({
  id: id.optional().describe("Left out for a new button"),
  isActive: z.boolean(),
  fields: z.array(ButtonFieldInput).max(BUTTON_LIST_LIMITS.fields),
  couriers: z.array(CourierInput).max(BUTTON_LIST_LIMITS.couriers),
  recipients: z.array(SetupRecipient).max(BUTTON_LIST_LIMITS.recipients),
});
export type SetupButton = z.infer<typeof SetupButton>;

export const SetupDepartment = z.strictObject({
  name: plainText({ max: 200 }).min(1).describe("As HRT names it"),
  hidden: z.boolean().describe("Left off the kiosk (D48)"),
  contacts: z
    .array(Email)
    .max(DEPARTMENT_CONTACTS_MAX)
    .describe("Emailed instead of its HRT managers; none for the managers"),
});
export type SetupDepartment = z.infer<typeof SetupDepartment>;

export const SiteSetup = z
  .strictObject({
    format: z.literal(SITE_SETUP_FORMAT),
    // Files written before a site had a working day end (D79) have none.
    settings: SiteSettingsInput.extend({
      workdayEndsAt: SiteSettingsInput.shape.workdayEndsAt.default(null),
    }),
    buttons: z
      .array(SetupButton)
      .max(SITE_BUTTONS_MAX)
      .describe("In the site's order, active or not"),
    departments: z
      .array(SetupDepartment)
      .describe("Only those hidden or with contacts of their own"),
  })
  .superRefine((setup, ctx) => {
    const problem = (
      path: (string | number)[],
      rule: string,
      message: string,
    ) => {
      ctx.addIssue({ code: "custom", path, message, params: { rule } });
    };

    // Each button's own rules, with each email standing for one person.
    const personIds = new Map<string, number>();
    const personId = (email: string) => {
      const known = personIds.get(email);
      if (known !== undefined) return known;
      personIds.set(email, personIds.size + 1);
      return personIds.size;
    };
    setup.buttons.forEach((button, i) => {
      const asInput: ButtonInput = {
        type: button.type,
        internalName: button.internalName,
        label: button.label,
        description: button.description,
        iconPreset: button.iconPreset,
        hostScope: button.hostScope,
        defaultVisitMinutes: button.defaultVisitMinutes,
        thanksHeader: button.thanksHeader,
        thanksBody: button.thanksBody,
        returningVisitors: button.returningVisitors,
        deliveryDirections: button.deliveryDirections,
        fields: button.fields,
        couriers: button.couriers,
        recipients: button.recipients.map(({ email, role }) => ({
          personId: personId(email),
          role,
        })),
      };
      for (const { path, rule, message } of buttonProblems(asInput)) {
        problem(["buttons", i, ...path], rule, message);
      }
    });

    // The site's own rules about sign-out buttons (D46).
    const signOuts = setup.buttons.flatMap((button, i) =>
      button.type === "SIGN_OUT" ? [i] : [],
    );
    for (const i of signOuts.slice(1)) {
      problem(
        ["buttons", i, "type"],
        "one_sign_out_per_site",
        "A site has one sign-out button at most.",
      );
    }
    const activeSignOut = setup.buttons.some(
      (button) => button.type === "SIGN_OUT" && button.isActive,
    );
    if (!setup.settings.showSignOutButton && !activeSignOut) {
      problem(
        ["settings", "showSignOutButton"],
        "needs_a_way_to_sign_out",
        "Visitors need a way to sign out: show the home screen's sign-out, or add an active sign-out button.",
      );
    }

    // Each id once in the whole file, as each is one row.
    const once = (kind: string) => {
      const seen = new Set<number>();
      return (itemId: number | undefined, path: (string | number)[]) => {
        if (itemId === undefined) return;
        if (seen.has(itemId)) {
          problem(
            path,
            "listed_twice",
            `This ${kind} id is in the file twice.`,
          );
        }
        seen.add(itemId);
      };
    };
    const buttonOnce = once("button");
    const fieldOnce = once("question");
    const courierOnce = once("courier");
    setup.buttons.forEach((button, i) => {
      buttonOnce(button.id, ["buttons", i, "id"]);
      button.fields.forEach((field, j) => {
        fieldOnce(field.id, ["buttons", i, "fields", j, "id"]);
      });
      button.couriers.forEach((courier, j) => {
        courierOnce(courier.id, ["buttons", i, "couriers", j, "id"]);
      });
    });

    // Each department once, and each contact once in it.
    const names = new Set<string>();
    setup.departments.forEach((department, i) => {
      const name = department.name.toLocaleLowerCase("en-AU");
      if (names.has(name)) {
        problem(
          ["departments", i, "name"],
          "listed_twice",
          "This department is in the file twice.",
        );
      }
      names.add(name);
      const emails = new Set<string>();
      department.contacts.forEach((email, j) => {
        if (emails.has(email)) {
          problem(
            ["departments", i, "contacts", j],
            "listed_twice",
            "This person is in the department's contacts twice.",
          );
        }
        emails.add(email);
      });
    });
  });
export type SiteSetup = z.infer<typeof SiteSetup>;
