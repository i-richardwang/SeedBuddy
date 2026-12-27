import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import { type ReactNode, useEffect, useRef } from "react";

import { useIsomorphicLayoutEffect } from "../hooks/useIsomorphicLayoutEffect";
import { ToolbarButton } from "./Toolbar";
import { Tooltip } from "./Tooltip";

const place = (group: HTMLElement) => {
  const active = group.querySelector<HTMLElement>(
    ".ui-toggle-group-item[data-pressed]",
  );
  if (!active) {
    delete group.dataset.indicator;
    return;
  }
  const { style } = group;
  style.setProperty("--ui-toggle-group-left", `${active.offsetLeft}px`);
  style.setProperty(
    "--ui-toggle-group-right",
    `${group.clientWidth - active.offsetLeft - active.offsetWidth}px`,
  );
  style.setProperty("--ui-toggle-group-width", `${active.offsetWidth}px`);
  group.dataset.indicator = "";
};

interface ToggleGroupOption<Value extends string> {
  disabled?: boolean;
  hotkey?: string;
  label: string;
  mark?: ReactNode;
  value: Value;
}

interface ToggleGroupProps<Value extends string> {
  "aria-label": string;
  onChange: (value: Value) => void;
  options: ToggleGroupOption<Value>[];
  value: Value | undefined;
  variant?: "ghost" | "outlined";
  toolbar?: boolean;
}

export function ToggleGroup<Value extends string>({
  "aria-label": ariaLabel,
  onChange,
  options,
  value,
  variant = "ghost",
  toolbar = false,
}: ToggleGroupProps<Value>) {
  const groupRef = useRef<HTMLDivElement>(null);

  // Run after every render (no deps) since value or option labels may shift the active item's geometry.
  useIsomorphicLayoutEffect(() => {
    if (groupRef.current) place(groupRef.current);
  });

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const observer = new ResizeObserver(() => place(group));
    observer.observe(group);
    return () => observer.disconnect();
  }, []);

  return (
    <BaseToggleGroup<Value>
      aria-label={ariaLabel}
      className="ui-toggle-group"
      data-variant={variant}
      ref={groupRef}
      value={value === undefined ? [] : [value]}
      onValueChange={(next) => {
        const picked = next[0];
        if (picked !== undefined && picked !== value) onChange(picked);
      }}
    >
      <span aria-hidden className="ui-toggle-group-indicator" />
      {options.map((option) => (
        <Tooltip hotkey={option.hotkey} key={option.value} placement="bottom">
          <Toggle<Value>
            render={toolbar ? <ToolbarButton /> : undefined}
            className="ui-toggle-group-item"
            disabled={option.disabled}
            value={option.value}
          >
            {option.mark}
            {option.label}
          </Toggle>
        </Tooltip>
      ))}
    </BaseToggleGroup>
  );
}
