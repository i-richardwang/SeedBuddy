import { Info } from "lucide-react";
import type { ReactNode } from "react";

import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

type HelpTipProps = {
  /** What the tooltip explains. */
  title: ReactNode;
} & (
  | {
      /** Visible text that opens the explanation and names the control. */
      children: ReactNode;
      label?: never;
      size?: never;
    }
  | {
      children?: never;
      /** Names the info icon, which has no text of its own. */
      label: string;
      size?: 12 | 14;
    }
);

/**
 * A focusable trigger for a short explanation: an info icon, or a piece of quiet text. Keyboard users reach it
 * and see the same tooltip, framed by the shared focus ring.
 */
export function HelpTip({ title, children, label, size = 14 }: HelpTipProps) {
  return (
    <Tooltip title={title}>
      <button type="button" aria-label={label} className="ui-help-tip">
        {children ?? <Icon icon={Info} size={size} />}
      </button>
    </Tooltip>
  );
}
