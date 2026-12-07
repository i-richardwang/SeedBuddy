import type { ReactNode } from "react";

import type { DropdownItem } from "../../ui/kit/DropdownMenu";

export interface ImageWorkbenchMenuControls {
  disabled: boolean;
  /** Workbench actions precede the owning page’s menu items. */
  extraItems: DropdownItem[];
}

export interface ImageWorkbenchContext {
  menu?: (controls: ImageWorkbenchMenuControls) => ReactNode;
  steps?: ReactNode;
  alert?: ReactNode;
  counted?: readonly string[];
  sections?: ReactNode;
  facts?: ReactNode;
  detailsCollapsible?: boolean;
  actions?: ReactNode;
  queue?: boolean;
}
