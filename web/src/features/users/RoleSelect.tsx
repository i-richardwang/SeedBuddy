import { USER_ROLES, type UserRole } from "../../domain/auth/schema";
import {
  Select,
  type SelectSize,
  type SelectVariant,
} from "../../ui/kit/Select";
import { userRoleLabel } from "./labels";

export function RoleSelect({
  "aria-label": ariaLabel,
  block,
  value,
  onChange,
  disabled,
  flush,
  size,
  variant,
}: {
  "aria-label"?: string;
  /** False hugs the label, so the chevron sits beside the role rather than at the cell's far edge. */
  block?: boolean;
  value: UserRole;
  onChange: (role: UserRole) => void;
  disabled: boolean;
  flush?: "start";
  size?: SelectSize;
  variant?: SelectVariant;
}) {
  return (
    <Select<UserRole>
      aria-label={ariaLabel}
      block={block}
      value={value}
      disabled={disabled}
      flush={flush}
      size={size}
      variant={variant}
      popupWidth="content"
      options={USER_ROLES.map((role) => ({
        value: role,
        label: userRoleLabel(role),
      }))}
      onChange={onChange}
    />
  );
}
