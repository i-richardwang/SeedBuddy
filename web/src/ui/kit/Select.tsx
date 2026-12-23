import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown, X } from "lucide-react";
import type { KeyboardEvent, ReactNode, SyntheticEvent } from "react";

import { m } from "../../paraglide/messages";
import { cn } from "./cn";
import { defaultPortalContainer } from "./floating";
import { Hotkey } from "./Hotkey";
import { Icon } from "./Icon";

export type SelectSize = "middle" | "small";
export type SelectVariant = "borderless" | "filled";

interface SelectOption<Value = string> {
  disabled?: boolean;
  hotkey?: string;
  label: ReactNode;
  value: Value;
}

interface SelectBaseProps<Value> {
  "aria-label"?: string;
  block?: boolean;
  className?: string;
  triggerRender?: BaseSelect.Trigger.Props["render"];
  disabled?: boolean;
  /** Aligns trigger text flush with the inline-start edge by offsetting horizontal padding. */
  flush?: "start";
  id?: string;
  options: SelectOption<Value>[];
  placeholder?: ReactNode;
  popupWidth?: "trigger" | "content";
  size?: SelectSize;
  variant?: SelectVariant;
}

type SelectProps<Value = string> = SelectBaseProps<Value> &
  (
    | {
        allowClear?: false;
        onChange: (value: Value) => void;
        /** Null until something is chosen; the placeholder shows meanwhile. */
        value: Value | null;
      }
    | {
        allowClear: true;
        onChange: (value: Value | null) => void;
        value: Value | null;
      }
  );

const TRIGGER_SIZE = {
  middle: "ui-select-trigger-middle",
  small: "ui-select-trigger-small",
} as const;

const TRIGGER_VARIANT = {
  borderless: "ui-select-borderless",
  filled: "ui-select-filled",
} as const;

const searchText = <Value,>(option: SelectOption<Value>) =>
  typeof option.label === "string" || typeof option.label === "number"
    ? String(option.label)
    : String(option.value);

export function Select<Value = string>(props: SelectProps<Value>) {
  const {
    "aria-label": ariaLabel,
    block,
    className,
    triggerRender,
    disabled,
    flush,
    id,
    options,
    placeholder,
    popupWidth = "trigger",
    size = "middle",
    value,
    variant,
  } = props;

  const emit = (next: Value | null) => {
    if (props.allowClear) props.onChange(next);
    else if (next !== null) props.onChange(next);
  };

  const optionOf = (optionValue: Value): SelectOption<Value> =>
    options.find((option) => Object.is(option.value, optionValue)) ?? {
      label: String(optionValue),
      value: optionValue,
    };

  const renderValue = (current: Value | null): ReactNode => {
    if (current === null)
      return placeholder === undefined ? null : (
        <span className="ui-select-value-text">{placeholder}</span>
      );
    return (
      <span className="ui-select-value-text">{optionOf(current).label}</span>
    );
  };

  const showClear = props.allowClear && value !== null && !disabled;

  // Stop pointer events so clicking the clear icon inside the trigger does not open the popup.
  const holdPointer = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const clearByKey = (event: KeyboardEvent) => {
    if (showClear && (event.key === "Backspace" || event.key === "Delete")) {
      event.preventDefault();
      emit(null);
    }
  };

  return (
    <BaseSelect.Root<Value>
      disabled={disabled}
      id={id}
      modal={false}
      value={value}
      onValueChange={emit}
    >
      <BaseSelect.Trigger
        render={triggerRender}
        aria-keyshortcuts={showClear ? "Backspace Delete" : undefined}
        aria-label={ariaLabel}
        className={cn(
          "ui-select-trigger",
          TRIGGER_SIZE[size],
          variant ? TRIGGER_VARIANT[variant] : "ui-select-auto",
          block === true && "ui-select-block",
          block === false && "ui-select-inline",
          flush === "start" && "ui-select-flush-start",
          className,
        )}
        disabled={disabled}
        onKeyDown={clearByKey}
      >
        <BaseSelect.Value className="ui-select-value">
          {renderValue}
        </BaseSelect.Value>
        <span className="ui-select-suffix">
          {showClear && (
            <span
              aria-hidden
              className="ui-select-clear"
              onClick={(event) => {
                holdPointer(event);
                emit(null);
              }}
              onMouseDown={holdPointer}
              onPointerDown={holdPointer}
            >
              <Icon icon={X} size={14} />
            </span>
          )}
          <BaseSelect.Icon className="ui-select-icon">
            <Icon icon={ChevronDown} size={14} className="ui-select-glyph" />
          </BaseSelect.Icon>
        </span>
      </BaseSelect.Trigger>

      <BaseSelect.Portal container={defaultPortalContainer()}>
        <BaseSelect.Positioner
          align="start"
          alignItemWithTrigger={false}
          className="ui-select-positioner"
          side="bottom"
          sideOffset={6}
        >
          <BaseSelect.Popup
            className={cn(
              "ui-dropdown-menu-popup",
              "ui-select-popup",
              popupWidth === "content" && "ui-select-popup-fit-content",
            )}
          >
            <BaseSelect.List className="ui-select-list">
              {options.length === 0 ? (
                <div className="ui-dropdown-menu-item ui-dropdown-menu-empty">
                  {m.ui_no_data()}
                </div>
              ) : (
                options.map((option) => (
                  <BaseSelect.Item
                    className="ui-dropdown-menu-item"
                    disabled={option.disabled}
                    key={String(option.value)}
                    label={searchText(option)}
                    value={option.value}
                  >
                    <BaseSelect.ItemText className="ui-dropdown-menu-label">
                      {option.label}
                    </BaseSelect.ItemText>
                    {option.hotkey && (
                      <span className="ui-select-item-hotkey">
                        <Hotkey keys={option.hotkey} />
                      </span>
                    )}
                    <BaseSelect.ItemIndicator className="ui-select-item-indicator">
                      <Icon icon={Check} size={14} />
                    </BaseSelect.ItemIndicator>
                  </BaseSelect.Item>
                ))
              )}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
