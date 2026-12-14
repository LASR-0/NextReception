import { expect, test } from "vitest";
import { noWarnings, someWarnings, warned } from "./test/warnings.js";
import {
  bannerText,
  buttonAddress,
  buttonProblem,
  departmentsAddress,
  listed,
  personAddress,
  raisesBanner,
} from "./warnings-view.js";

// The routing warnings' words and addresses (brief 5, I1). Invented
// people and sites.

const button = someWarnings().buttons[0];
const department = someWarnings().departments[0];

test("buttons, departments and loops raise the banner; dead ends alone don't", () => {
  expect(raisesBanner(noWarnings)).toBe(false);
  expect(raisesBanner(someWarnings())).toBe(true);
  expect(
    raisesBanner({ ...noWarnings, deadEnds: someWarnings().deadEnds }),
  ).toBe(false);
  expect(raisesBanner({ ...noWarnings, loops: someWarnings().loops })).toBe(
    true,
  );
});

test("lists in words", () => {
  expect(listed([])).toBe("");
  expect(listed(["a"])).toBe("a");
  expect(listed(["a", "b"])).toBe("a and b");
  expect(listed(["a", "b", "c"])).toBe("a, b and c");
});

test("the banner counts what reaches nobody, and the loops", () => {
  expect(bannerText(someWarnings())).toBe(
    "1 button and 1 department on the iPads reach nobody now. 1 backup chain goes round in a loop.",
  );
  expect(bannerText({ ...noWarnings, buttons: someWarnings().buttons })).toBe(
    "1 button on the iPads reaches nobody now.",
  );
  expect(
    bannerText({
      ...noWarnings,
      departments: [department, department].flatMap((d) =>
        d === undefined ? [] : [d],
      ),
    }),
  ).toBe("2 departments on the iPads reach nobody now.");
  expect(
    bannerText({
      ...noWarnings,
      loops: [...someWarnings().loops, ...someWarnings().loops],
    }),
  ).toBe("2 backup chains go round in a loop.");
});

test("says what's wrong with a button", () => {
  expect(buttonProblem("REACHES_NOBODY")).toBe(
    "Nobody it tells can be told now, and nobody in its fallback group either.",
  );
  expect(buttonProblem("FALLBACK_REACHES_NOBODY")).toBe(
    "Nobody in its fallback group can be told now, so a visitor whose host can't be told reaches nobody.",
  );
});

test("each warning's address is where it's fixed", () => {
  if (button === undefined) throw new Error("A button warning");
  expect(buttonAddress(button)).toBe("/kiosk/buttons/1?site=1");
  expect(departmentsAddress(3)).toBe("/kiosk/departments?site=3");
  expect(personAddress(warned(53, "Ann Example"))).toBe("/people/53?site=1");
  expect(personAddress(warned(54, "Ola Example", null))).toBeNull();
});
