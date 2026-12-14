import { iconPictures } from "@nextreception/contract";
import * as octicons from "@primer/octicons-react";
import { expect, test } from "vitest";
import { ICONS } from "./icons.js";

// Each icon preset (D58) names an Octicon for the dashboard's preview of a
// kiosk button. The name must be one @primer/octicons-react has, as the
// component it exports: "sign-out" is SignOutIcon.
const componentName = (octicon: string) =>
  `${octicon
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")}Icon`;

test.each(Object.entries(iconPictures))(
  "%s's Octicon is in @primer/octicons-react",
  (_preset, { octicon }) => {
    expect(octicons).toHaveProperty(componentName(octicon));
  },
);

test.each(Object.entries(iconPictures))(
  "%s's preview shows its Octicon",
  (preset, { octicon }) => {
    expect(ICONS[preset as keyof typeof ICONS]).toBe(
      octicons[componentName(octicon) as keyof typeof octicons],
    );
  },
);
