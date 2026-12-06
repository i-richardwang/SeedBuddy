import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { m } from "../../paraglide/messages";
import { useAppShell } from "./AppShell";
import { Icon, type IconProps } from "./Icon";
import { ScrollShadow } from "./ScrollShadow";
import { Tag } from "./Tag";
import { OverflowTooltip, Tooltip } from "./Tooltip";

const MAX_BADGE_COUNT = 99;

export interface AppNavItem {
  count?: number;
  countLabel?: string;
  href: string;
  icon: IconProps["icon"];
  label: string;
}

function formatNavCount(count: number): string {
  return count > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : String(count);
}

export interface AppNavGroup {
  empty: string;
  items: AppNavItem[];
  key: string;
  label: string;
}

export interface AppNavLinkProps {
  "aria-current"?: "page";
  children: ReactNode;
  className: string;
  "data-active": boolean;
  href: string;
  onClick: () => void;
}

export function matchesNavPath(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

// Prefer the longest matching href so nested routes highlight only the most specific item.
function resolveActiveHref(pathname: string, items: readonly AppNavItem[]) {
  return items
    .filter((item) => matchesNavPath(pathname, item.href))
    .sort((left, right) => right.href.length - left.href.length)[0]?.href;
}

export function AppNav({
  groups,
  items,
  pathname,
  renderLink,
}: {
  groups: AppNavGroup[];
  items: AppNavItem[];
  pathname: string;
  renderLink: (props: AppNavLinkProps) => ReactNode;
}) {
  const activeHref = resolveActiveHref(pathname, [
    ...items,
    ...groups.flatMap((group) => group.items),
  ]);
  const link = (item: AppNavItem, iconSize: number) => (
    <AppNavLink
      active={item.href === activeHref}
      iconSize={iconSize}
      item={item}
      key={item.href}
      renderLink={renderLink}
    />
  );
  return (
    <ScrollShadow
      aria-label={m.ui_nav_label()}
      as="nav"
      className="ui-app-nav"
      size={4}
    >
      <div className="ui-app-nav-places">
        {items.map((item) => link(item, 18))}
      </div>
      {groups.map((group) => (
        <Collapsible.Root
          className="ui-app-nav-group"
          defaultOpen
          key={group.key}
        >
          <Collapsible.Trigger className="ui-app-nav-group-trigger">
            <span className="ui-app-nav-group-label">{group.label}</span>
            {group.items.length > 0 ? <span>{group.items.length}</span> : null}
            <span aria-hidden className="ui-app-nav-group-indicator">
              <Icon icon={ChevronRight} size={14} />
            </span>
          </Collapsible.Trigger>
          <Collapsible.Panel className="ui-app-nav-group-panel">
            <div className="ui-app-nav-group-content">
              {group.items.length > 0 ? (
                group.items.map((item) => link(item, 16))
              ) : (
                <p className="ui-app-nav-group-empty">{group.empty}</p>
              )}
            </div>
          </Collapsible.Panel>
        </Collapsible.Root>
      ))}
    </ScrollShadow>
  );
}

function AppNavLink({
  active,
  iconSize,
  item,
  renderLink,
}: {
  active: boolean;
  iconSize: number;
  item: AppNavItem;
  renderLink: (props: AppNavLinkProps) => ReactNode;
}) {
  const shell = useAppShell();
  return renderLink({
    "aria-current": active ? "page" : undefined,
    children: (
      <>
        <span className="ui-app-nav-item-icon">
          <Icon icon={item.icon} size={iconSize} />
        </span>
        <OverflowTooltip placement="right" title={item.label}>
          <span className="ui-app-nav-item-label">{item.label}</span>
        </OverflowTooltip>
        {item.count ? (
          <Tooltip placement="right" title={item.countLabel}>
            <Tag aria-label={item.countLabel} size="small">
              {formatNavCount(item.count)}
            </Tag>
          </Tooltip>
        ) : null}
      </>
    ),
    className: "ui-app-nav-item",
    "data-active": active,
    href: item.href,
    onClick: shell.closeNavigation,
  });
}
