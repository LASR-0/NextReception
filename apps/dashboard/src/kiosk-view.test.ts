import { expect, test } from "vitest";
import { layoutParts, publishStatus } from "./kiosk-view.js";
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
