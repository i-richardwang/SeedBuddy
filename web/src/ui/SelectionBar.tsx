import { ChevronDown, type LucideIcon, X } from "lucide-react";
import type { ReactNode } from "react";

import { m } from "../paraglide/messages";
import { ActionIcon } from "./kit/ActionIcon";
import { Button } from "./kit/Button";
import { type DropdownItem, DropdownMenu } from "./kit/DropdownMenu";
import { Icon } from "./kit/Icon";
import { useIsMobile } from "./kit/mediaQuery";
import { Text } from "./kit/Text";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "./kit/Toolbar";
import { Tooltip } from "./kit/Tooltip";

export type SelectionAction = {
  key: string;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
  disabled?: boolean;
  /** Why the action is unavailable; shown as a tooltip only while disabled. */
  disabledReason?: string;
} & (
  | { menu: DropdownItem[]; onClick?: never }
  | { menu?: never; onClick: () => void }
);

/**
 * Floating bulk-action bar for a selection. It anchors to a zero-height sticky slot that is always in
 * the flow, so selecting the first row never shifts the page. Phones get icon-only actions named by
 * tooltips; wider screens show labels and add a tooltip only to explain a disabled action.
 */
export function SelectionBar({
  actions,
  count,
  countLabel,
  extra,
  label,
  onClear,
}: {
  actions: SelectionAction[];
  count: number;
  countLabel: string;
  /** Sits after the count, e.g. a "select all matching" button rendered with `ToolbarButton`. */
  extra?: ReactNode;
  label: string;
  onClear: () => void;
}) {
  const iconOnly = useIsMobile();
  return (
    <div className="pointer-events-none sticky bottom-3 z-float h-0 shrink-0">
      {count > 0 ? (
        <div className="absolute inset-x-0 bottom-0 flex justify-center px-3 *:pointer-events-auto">
          <Toolbar aria-label={label}>
            <Text
              as="span"
              size="xs"
              weight="medium"
              className="px-3 whitespace-nowrap tabular-nums"
            >
              {countLabel}
            </Text>
            {extra}
            {actions.length > 0 ? <ToolbarSeparator /> : null}
            {actions.map((action) => (
              <SelectionActionButton
                key={action.key}
                action={action}
                iconOnly={iconOnly}
              />
            ))}
            <ToolbarSeparator />
            <ActionIcon
              icon={X}
              size="middle"
              title={m.ui_selection_clear()}
              onClick={onClear}
              render={<ToolbarButton />}
            />
          </Toolbar>
        </div>
      ) : null}
    </div>
  );
}

function SelectionActionButton({
  action,
  iconOnly,
}: {
  action: SelectionAction;
  iconOnly: boolean;
}) {
  const { danger, disabled, disabledReason, icon, label, menu, onClick } =
    action;
  const reason = disabled ? disabledReason : undefined;

  const trigger = iconOnly ? (
    <ActionIcon
      aria-label={label}
      danger={danger}
      disabled={disabled}
      icon={icon}
      size="middle"
      title={reason ?? label}
      onClick={onClick}
      render={<ToolbarButton disabled={disabled} />}
    />
  ) : (
    <Button
      type="text"
      danger={danger}
      disabled={disabled}
      icon={icon}
      onClick={onClick}
      render={<ToolbarButton disabled={disabled} />}
    >
      {label}
      {menu ? <Icon icon={ChevronDown} size={14} /> : null}
    </Button>
  );

  const control = menu ? (
    <DropdownMenu disabled={disabled} items={menu}>
      {trigger}
    </DropdownMenu>
  ) : (
    trigger
  );

  // Icon-only triggers carry their own tooltip; labelled ones only explain why they are disabled.
  return !iconOnly && reason ? (
    <Tooltip title={reason}>{control}</Tooltip>
  ) : (
    control
  );
}
