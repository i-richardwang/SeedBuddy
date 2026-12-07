import { Toolbar as ToolbarPrimitive } from "@base-ui/react/toolbar";

import { cn } from "./cn";
import { Flexbox } from "./Flex";
import { TooltipGroup } from "./Tooltip";

interface ToolbarProps extends Omit<
  ToolbarPrimitive.Root.Props,
  "className" | "orientation" | "disabled"
> {
  className?: string;
}

// Start-aligned so an overflowing toolbar scrolls from its first control (centering would push it into negative scroll space);
// 4px padding holds the 2px focus ring plus its 2px offset inside the scroll clip. The 2px gap is the kit's one sub-grid gap: it keeps icon buttons reading as one group.
export function Toolbar({ children, className, ...props }: ToolbarProps) {
  return (
    <ToolbarPrimitive.Root
      className={cn("ui-toolbar", className)}
      orientation="horizontal"
      render={<Flexbox horizontal align="center" gap={2} padding={4} />}
      {...props}
    >
      <TooltipGroup>{children}</TooltipGroup>
    </ToolbarPrimitive.Root>
  );
}

export const ToolbarButton: typeof ToolbarPrimitive.Button =
  ToolbarPrimitive.Button;

export function ToolbarSeparator(
  props: Omit<ToolbarPrimitive.Separator.Props, "className">,
) {
  return (
    <ToolbarPrimitive.Separator className="ui-toolbar-separator" {...props} />
  );
}
