import { Menu } from "@base-ui/react/menu";
import { Check, type LucideIcon } from "lucide-react";
import type { Key, ReactElement } from "react";

import { cn } from "./cn";
import { defaultPortalContainer, triggerRender } from "./floating";
import { Icon } from "./Icon";
import { resolveNativeButton } from "./nativeButton";

interface MenuItemType {
  danger?: boolean;
  disabled?: boolean;
  href?: string;
  icon?: LucideIcon;
  key: Key;
  label: string;
  onClick?: () => void;
  type?: "item";
}

interface MenuCheckboxType {
  type: "checkbox";
  key: Key;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

interface MenuDividerType {
  type: "divider";
}

export type DropdownItem = MenuItemType | MenuDividerType | MenuCheckboxType;

function renderItems(items: DropdownItem[]) {
  const reserveIconSpace = items.some(
    (item) =>
      item.type === "checkbox" || (item.type !== "divider" && item.icon),
  );
  return items.map((item, index) => {
    if (item.type === "divider") {
      return (
        <Menu.Separator className="ui-dropdown-menu-separator" key={index} />
      );
    }
    if (item.type === "checkbox")
      return (
        <Menu.CheckboxItem
          className="ui-dropdown-menu-item"
          key={item.key}
          checked={item.checked}
          disabled={item.disabled}
          onCheckedChange={item.onChange}
          closeOnClick={false}
        >
          <span className="ui-dropdown-menu-item-content">
            <span className="ui-dropdown-menu-icon">
              <Menu.CheckboxItemIndicator>
                <Icon icon={Check} />
              </Menu.CheckboxItemIndicator>
            </span>
            <span className="ui-dropdown-menu-label">{item.label}</span>
          </span>
        </Menu.CheckboxItem>
      );
    const className = cn(
      "ui-dropdown-menu-item",
      item.danger && "ui-dropdown-menu-danger",
    );
    return item.href ? (
      <Menu.LinkItem
        className={className}
        closeOnClick
        href={item.href}
        key={item.key}
        label={item.label}
      >
        <MenuItemContent item={item} reserveIconSpace={reserveIconSpace} />
      </Menu.LinkItem>
    ) : (
      <Menu.Item
        className={className}
        disabled={item.disabled}
        key={item.key}
        label={item.label}
        onClick={item.onClick}
      >
        <MenuItemContent item={item} reserveIconSpace={reserveIconSpace} />
      </Menu.Item>
    );
  });
}

function MenuItemContent({
  item,
  reserveIconSpace,
}: {
  item: MenuItemType;
  reserveIconSpace: boolean;
}) {
  return (
    <div className="ui-dropdown-menu-item-content">
      {reserveIconSpace ? (
        <span aria-hidden={!item.icon} className="ui-dropdown-menu-icon">
          {item.icon ? <Icon icon={item.icon} /> : null}
        </span>
      ) : null}
      <span className="ui-dropdown-menu-label">{item.label}</span>
    </div>
  );
}

interface DropdownMenuProps {
  children: ReactElement;
  items: DropdownItem[];
  align?: "start" | "end";
  disabled?: boolean;
}

export function DropdownMenu({
  children,
  items,
  align = "start",
  disabled = false,
}: DropdownMenuProps) {
  return (
    <Menu.Root modal={false} disabled={disabled}>
      <Menu.Trigger
        nativeButton={resolveNativeButton(children)}
        render={triggerRender(children)}
      />
      <Menu.Portal container={defaultPortalContainer()}>
        <Menu.Positioner
          align={align}
          className="ui-dropdown-menu-positioner"
          side="bottom"
          sideOffset={6}
        >
          <Menu.Popup className="ui-dropdown-menu-popup">
            {renderItems(items)}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
