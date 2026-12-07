import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { CheckboxGroup as BaseCheckboxGroup } from "@base-ui/react/checkbox-group";
import { CheckIcon, MinusIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { Text } from "./Text";

const MARK = { size: 12, strokeWidth: 3 };

interface CheckboxProps {
  "aria-label"?: string;
  /** Renders a full-width list row: the whole row toggles; its content is phrasing (spans) laid out as a block that truncates. */
  block?: boolean;
  checked?: boolean;
  children?: ReactNode;
  disabled?: boolean;
  indeterminate?: boolean;
  onChange?: (checked: boolean) => void;
  value?: string;
}

function CheckboxBox({
  onChange,
  labelledBy,
  ...rest
}: Omit<CheckboxProps, "children"> & { labelledBy?: string }) {
  return (
    <BaseCheckbox.Root
      aria-labelledby={labelledBy}
      className="ui-checkbox"
      onCheckedChange={onChange}
      {...rest}
    >
      <BaseCheckbox.Indicator
        className="ui-checkbox-indicator"
        render={(props, state) => (
          <span {...props}>
            {state.indeterminate ? (
              <MinusIcon {...MARK} />
            ) : (
              <CheckIcon {...MARK} />
            )}
          </span>
        )}
      />
    </BaseCheckbox.Root>
  );
}

export function Checkbox({ block, children, ...rest }: CheckboxProps) {
  const textId = useId();

  if (!children) return <CheckboxBox {...rest} />;

  if (block) {
    return (
      <label
        className="ui-checkbox-row"
        data-disabled={rest.disabled ? "" : undefined}
      >
        <CheckboxBox labelledBy={textId} {...rest} />
        <span className="ui-checkbox-row-content" id={textId}>
          {children}
        </span>
      </label>
    );
  }

  return (
    <label className="ui-checkbox-label">
      {/* Bind aria-labelledby explicitly so an enclosing Field label does not override the option label. */}
      <CheckboxBox labelledBy={textId} {...rest} />
      <Text as="span" id={textId} disabled={rest.disabled}>
        {children}
      </Text>
    </label>
  );
}

interface CheckboxGroupOption {
  disabled?: boolean;
  label: ReactNode;
  value: string;
}

interface CheckboxGroupProps {
  disabled?: boolean;
  onChange: (value: string[]) => void;
  options: CheckboxGroupOption[];
  value: string[];
}

export function CheckboxGroup({
  disabled,
  onChange,
  options,
  value,
}: CheckboxGroupProps) {
  return (
    <BaseCheckboxGroup
      className="ui-checkbox-group"
      disabled={disabled}
      onValueChange={onChange}
      value={value}
    >
      {options.map((item) => (
        <Checkbox key={item.value} value={item.value} disabled={item.disabled}>
          {item.label}
        </Checkbox>
      ))}
    </BaseCheckboxGroup>
  );
}
