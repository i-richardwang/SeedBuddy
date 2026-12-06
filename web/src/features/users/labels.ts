import type { UserRole } from "../../domain/auth/schema";
import { m } from "../../paraglide/messages";

const USER_ROLE_LABELS = {
  admin: m.role_admin,
  member: m.role_member,
} as const satisfies Record<UserRole, () => string>;

export function userRoleLabel(value: UserRole): string {
  return USER_ROLE_LABELS[value]();
}
