import { Ellipsis } from "lucide-react";

import { ActionIcon } from "./kit/ActionIcon";
import { Button } from "./kit/Button";
import { type DropdownItem, DropdownMenu } from "./kit/DropdownMenu";

type ActionsMenuProps = {
  label: string;
  items: DropdownItem[];
};

export function RowMenu({
  label,
  items,
  busy,
}: ActionsMenuProps & { busy?: boolean }) {
  return (
    <DropdownMenu items={items} align="end">
      <ActionIcon
        icon={Ellipsis}
        size="small"
        loading={busy}
        aria-label={label}
      />
    </DropdownMenu>
  );
}

export function PageMenu({
  label,
  items,
  variant = "page",
  disabled,
}: ActionsMenuProps & {
  variant?: "page" | "header";
  disabled?: boolean;
}) {
  return (
    <DropdownMenu items={items} align="end" disabled={disabled}>
      {variant === "header" ? (
        <ActionIcon
          icon={Ellipsis}
          size="header"
          disabled={disabled}
          aria-label={label}
        />
      ) : (
        <Button icon={Ellipsis} disabled={disabled} aria-label={label} />
      )}
    </DropdownMenu>
  );
}
