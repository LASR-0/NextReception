import type { SiteDepartment } from "@nextreception/contract";
import { expect, test } from "vitest";
import { departmentState, onKioskText } from "./department-view.js";

// What the Departments tab says about each department (brief 5, H1).

const department = (fields: Partial<SiteDepartment>): SiteDepartment => ({
  id: 1,
  name: "Workshop",
  parentId: null,
  depth: 0,
  hidden: false,
  managers: [],
  hasHrtManager: true,
  hasManagerAtSite: true,
  onKiosk: true,
  ...fields,
});

test("says why a department is off the kiosk, HRT's reasons first", () => {
  expect(departmentState(department({}))).toEqual({
    onKiosk: true,
    canShow: true,
    reason: null,
  });
  expect(departmentState(department({ hidden: true }))).toEqual({
    onKiosk: false,
    canShow: true,
    reason: "Hidden here.",
  });
  // Hidden, and with no manager here: HRT is what to fix.
  const elsewhere = departmentState(
    department({ hidden: true, hasManagerAtSite: false }),
  );
  expect(elsewhere.canShow).toBe(false);
  expect(elsewhere.reason).toContain("other sites");
  const none = departmentState(
    department({ hasHrtManager: false, hasManagerAtSite: false }),
  );
  expect(none.canShow).toBe(false);
  expect(none.reason).toContain("No manager in HRT");
});

test("counts the departments on the kiosk", () => {
  expect(onKioskText([department({})])).toBe("1 of 1 department on the kiosk");
  expect(
    onKioskText([department({}), department({ id: 2, hidden: true })]),
  ).toBe("1 of 2 departments on the kiosk");
});
