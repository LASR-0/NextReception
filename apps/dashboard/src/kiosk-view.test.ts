import { expect, test } from "vitest";
import {
  hostSearchHint,
  layoutParts,
  publishStatus,
  questionStep,
} from "./kiosk-view.js";
import { aSite } from "./test/sites.js";

test("the publish state says what the iPads show", () => {
  expect(
    publishStatus(aSite({ publishedAt: null, publishedBy: null })),
  ).toEqual({
    label: "Not published",
    variant: "attention",
    description: "The iPads here can't be used until this site is published.",
  });
  expect(publishStatus(aSite({ hasUnpublishedChanges: true }))).toEqual({
    label: "Unpublished changes",
    variant: "attention",
    description:
      "Published 14 Dec 2026, 9:05 am by alex.example@example.org. The iPads show that until you publish again.",
  });
  expect(publishStatus(aSite()).description).toBe(
    "Published 14 Dec 2026, 9:05 am by alex.example@example.org. The iPads show what's here.",
  );
});

test("each layout puts the logo and the welcome in its order", () => {
  expect(layoutParts("LOGO_TEXT")).toEqual(["logo", "welcome"]);
  expect(layoutParts("TEXT_LOGO")).toEqual(["welcome", "logo"]);
  expect(layoutParts("TEXT")).toEqual(["welcome"]);
  expect(layoutParts("LOGO")).toEqual(["logo"]);
  expect(layoutParts("EMPTY")).toEqual([]);
});

test("a question's step counts only the questions asked", () => {
  const fields = [
    { isActive: true },
    { isActive: false },
    { isActive: true },
    { isActive: true },
  ];
  expect(questionStep(fields, 0)).toEqual({ step: 1, steps: 3 });
  expect(questionStep(fields, 2)).toEqual({ step: 2, steps: 3 });
  expect(questionStep(fields, 3)).toEqual({ step: 3, steps: 3 });
  expect(questionStep(fields, 1)).toBeNull();
  expect(questionStep(fields, 4)).toBeNull();
});

test("the search for who they're here to see hints at who can be picked", () => {
  expect(hostSearchHint("PEOPLE")).toBe("Type a name");
  expect(hostSearchHint("DEPARTMENTS")).toBe("Type a department");
  expect(hostSearchHint("BOTH")).toBe("Type a name or a department");
  expect(hostSearchHint(null)).toBe("Type a name");
});
