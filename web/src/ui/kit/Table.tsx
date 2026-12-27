import { ChevronDown, LoaderCircle } from "lucide-react";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

import { m } from "../../paraglide/messages";
import { useIsomorphicLayoutEffect } from "../hooks/useIsomorphicLayoutEffect";
import { Checkbox } from "./Checkbox";
import { cn } from "./cn";
import { type DropdownItem, DropdownMenu } from "./DropdownMenu";
import { EmptyPlace } from "./Empty";
import { Icon } from "./Icon";

interface TableProps extends Omit<
  ComponentProps<"table">,
  "className" | "style"
> {
  empty?: ReactNode;
  footer?: ReactNode;
  toolbar?: ReactNode;
  narrow?: "scroll" | "cards";
  size?: "small" | "middle";
  variant?: "outlined" | "borderless";
}

export function Table({
  empty,
  footer,
  narrow = "scroll",
  size = "middle",
  toolbar,
  variant = "outlined",
  ...props
}: TableProps) {
  const { contentRef, onScroll, shadow, tableRef } = useFixedColumns();
  const isEmpty = empty !== undefined;
  if (isEmpty && toolbar == null) {
    return <EmptyPlace variant={variant}>{empty}</EmptyPlace>;
  }
  return (
    <div
      data-variant={variant}
      className={cn(
        "ui-table-wrapper",
        size === "small" && "ui-table-small",
        narrow === "cards" && "ui-table-narrow-cards",
      )}
    >
      <div
        className={cn(
          "ui-table",
          shadow.start && "ui-table-fix-start-shadow-show",
          shadow.end && "ui-table-fix-end-shadow-show",
        )}
      >
        {toolbar != null ? (
          <div className="ui-table-toolbar">{toolbar}</div>
        ) : null}
        {isEmpty ? (
          <EmptyPlace>{empty}</EmptyPlace>
        ) : (
          <div className="ui-table-container">
            <div
              className="ui-table-content"
              ref={contentRef}
              onScroll={onScroll}
            >
              <table ref={tableRef} {...props} />
            </div>
          </div>
        )}
        {footer != null && !isEmpty ? (
          <div className="ui-table-footer">{footer}</div>
        ) : null}
      </div>
    </div>
  );
}

// Computes cumulative sticky inline offsets for pinned columns and tracks horizontal scroll shadows.
function useFixedColumns() {
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const [table, setTable] = useState<HTMLTableElement | null>(null);
  const [shadow, setShadow] = useState({ start: false, end: false });

  const measureScroll = useCallback(() => {
    if (!content) return;
    const scrolled = Math.abs(content.scrollLeft);
    const start = scrolled > 0;
    const end = scrolled < content.scrollWidth - content.clientWidth - 1;
    setShadow((previous) =>
      previous.start === start && previous.end === end
        ? previous
        : { start, end },
    );
  }, [content]);

  const place = useCallback(() => {
    if (!table) return;
    for (const row of table.rows) {
      const cells = [...row.cells];
      let start = 0;
      for (const cell of cells) {
        if (!cell.classList.contains("ui-table-cell-fix-start")) continue;
        cell.style.insetInlineStart = `${start}px`;
        start += cell.getBoundingClientRect().width;
      }
      let end = 0;
      for (const cell of cells.reverse()) {
        if (!cell.classList.contains("ui-table-cell-fix-end")) continue;
        cell.style.insetInlineEnd = `${end}px`;
        end += cell.getBoundingClientRect().width;
      }
    }
    measureScroll();
  }, [measureScroll, table]);

  useIsomorphicLayoutEffect(place);

  useEffect(() => {
    if (!table || !content) return;
    const observer = new ResizeObserver(place);
    observer.observe(table);
    observer.observe(content);
    return () => observer.disconnect();
  }, [content, place, table]);

  return {
    contentRef: setContent,
    onScroll: measureScroll,
    shadow,
    tableRef: setTable,
  };
}

export function TableHeader({ className, ...props }: ComponentProps<"thead">) {
  return <thead className={cn("ui-table-thead", className)} {...props} />;
}

export function TableBody({ className, ...props }: ComponentProps<"tbody">) {
  return <tbody className={cn("ui-table-tbody", className)} {...props} />;
}

// Interactive descendants and selection cells excluded from whole-row click forwarding.
const CONTROLS =
  "a, button, input, select, textarea, label, [role='button'], [role='checkbox'], [role='combobox'], [role='switch'], [role='menuitem'], .ui-table-selection-column";

// Forward row clicks to the title's link, or the button that unfolds the row, with modifiers intact,
// keeping a single keyboard tab stop.
function clickTitle(event: MouseEvent<HTMLTableRowElement>) {
  const row = event.currentTarget;
  const control = (event.target as Element).closest(CONTROLS);
  if (control !== null && row.contains(control)) return;
  // Ignore clicks after a text-selection drag.
  if (window.getSelection()?.toString()) return;
  const title = row.querySelector<HTMLElement>(
    ':scope > [data-slot="title"] :is(a[href], button[aria-expanded])',
  );
  title?.dispatchEvent(
    new globalThis.MouseEvent(event.type, {
      altKey: event.altKey,
      bubbles: true,
      button: event.button,
      cancelable: true,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    }),
  );
}

export function TableRow({
  className,
  clickable,
  ...props
}: ComponentProps<"tr"> & { clickable?: boolean }) {
  return (
    <tr
      className={cn("ui-table-row", className)}
      {...(clickable && {
        "data-clickable": "",
        onAuxClick: (event: MouseEvent<HTMLTableRowElement>) => {
          if (event.button === 1) clickTitle(event);
        },
        onClick: clickTitle,
      })}
      {...props}
    />
  );
}

type Fixed = "start" | "end";

const FIXED = {
  start: "ui-table-cell-fix-start",
  end: "ui-table-cell-fix-end",
} satisfies Record<Fixed, string>;

function fixedClass(fixed: Fixed | undefined) {
  return fixed && ["ui-table-cell-fix", FIXED[fixed]];
}

interface TableHeadProps extends ComponentProps<"th"> {
  fixed?: Fixed;
  numeric?: boolean;
}

export function TableHead({
  className,
  fixed,
  numeric,
  ...props
}: TableHeadProps) {
  return (
    <th
      className={cn(
        "ui-table-cell",
        fixedClass(fixed),
        numeric && "ui-table-cell-numeric",
        className,
      )}
      scope="col"
      {...props}
    />
  );
}

interface TableCellProps extends ComponentProps<"td"> {
  cellLabel?: string;
  cellSlot?: "title" | "actions";
  fixed?: Fixed;
  numeric?: boolean;
}

export function TableCell({
  cellLabel,
  cellSlot,
  className,
  fixed,
  numeric,
  ...props
}: TableCellProps) {
  return (
    <td
      className={cn(
        "ui-table-cell",
        fixedClass(fixed),
        numeric && "ui-table-cell-numeric",
        className,
      )}
      data-label={cellLabel}
      data-slot={cellSlot}
      {...props}
    />
  );
}

interface SelectionProps {
  checked: boolean;
  fixed?: Fixed;
  onChange: (checked: boolean) => void;
}

export function TableSelectionHead({
  checked,
  disabled,
  fixed,
  indeterminate,
  onChange,
}: SelectionProps & {
  disabled?: boolean;
  indeterminate?: boolean;
}) {
  return (
    <th
      className={cn(
        "ui-table-cell ui-table-selection-column",
        fixedClass(fixed),
      )}
      scope="col"
    >
      <Checkbox
        aria-label={m.ui_table_select_all()}
        checked={checked}
        disabled={disabled}
        indeterminate={indeterminate}
        onChange={onChange}
      />
    </th>
  );
}

export function TableSelectionCell({
  "aria-label": ariaLabel,
  checked,
  fixed,
  onChange,
}: SelectionProps & { "aria-label": string }) {
  return (
    <td
      className={cn(
        "ui-table-cell ui-table-selection-column",
        fixedClass(fixed),
      )}
      data-slot="selection"
    >
      <Checkbox aria-label={ariaLabel} checked={checked} onChange={onChange} />
    </td>
  );
}

export function TableHeadMenu({
  "aria-label": ariaLabel,
  children,
  items,
  busy = false,
}: {
  "aria-label": string;
  children: ReactNode;
  items: DropdownItem[];
  busy?: boolean;
}) {
  return (
    <DropdownMenu items={items} disabled={busy}>
      <button
        aria-label={ariaLabel}
        aria-busy={busy || undefined}
        className="ui-table-head-menu"
        type="button"
      >
        {children}
        <Icon
          className="ui-table-head-menu-icon"
          icon={busy ? LoaderCircle : ChevronDown}
          size={12}
          spin={busy}
        />
      </button>
    </DropdownMenu>
  );
}
