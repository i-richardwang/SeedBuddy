import { Check } from "lucide-react";
import type { ReactNode } from "react";

import { Icon } from "./Icon";

/** A full-row radio option. Rows in the same list share a name. */
export function OptionRow({
  children,
  disabled,
  name,
  checked,
  onSelect,
}: {
  children: ReactNode;
  disabled?: boolean;
  name: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <label className="ui-option-row">
      <input
        type="radio"
        className="sr-only"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="ui-option-row-content">{children}</span>
      <span aria-hidden className="ui-option-row-indicator">
        {checked ? <Icon icon={Check} size={14} /> : null}
      </span>
    </label>
  );
}
