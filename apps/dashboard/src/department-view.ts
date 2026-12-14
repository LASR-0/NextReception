import type { SiteDepartment } from "@nextreception/contract";

// What Kiosk setup's Departments tab says about each department (brief 5,
// H1; D84, D86): whether visitors can pick it here, and why not.

export interface DepartmentState {
  // On the kiosk now, in this setup.
  onKiosk: boolean;
  // Whether an admin can put it on: only with a manager based here.
  canShow: boolean;
  // Why it's off, in words; null when it's on.
  reason: string | null;
}

export function departmentState(department: SiteDepartment): DepartmentState {
  if (!department.hasHrtManager) {
    return {
      onKiosk: false,
      canShow: false,
      reason:
        "No manager in HRT, so no one would be told. Name one in HRT to show it.",
    };
  }
  if (!department.hasManagerAtSite) {
    return {
      onKiosk: false,
      canShow: false,
      reason:
        "Its managers in HRT are all based at other sites. Update it in HRT to show it here.",
    };
  }
  if (department.hidden) {
    return { onKiosk: false, canShow: true, reason: "Hidden here." };
  }
  return { onKiosk: true, canShow: true, reason: null };
}

// How many are on the kiosk, in words.
export function onKioskText(departments: readonly SiteDepartment[]): string {
  const on = departments.filter((d) => departmentState(d).onKiosk).length;
  const all = departments.length;
  return `${String(on)} of ${String(all)} ${all === 1 ? "department" : "departments"} on the kiosk`;
}
