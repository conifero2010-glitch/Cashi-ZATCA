import type { UserRole } from "./types";

export function canManageShifts(role: UserRole) {
  return role === "admin" || role === "manager";
}

export function screenAfterShiftLookup(role: UserRole, hasOpenShift: boolean, preferManagement: boolean) {
  if (hasOpenShift) return "sales";
  return preferManagement && canManageShifts(role) ? "admin" : "open_shift";
}

export function screenAfterShiftClosed(role: UserRole) {
  return canManageShifts(role) ? "admin" : "login";
}
