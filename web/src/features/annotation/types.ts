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
  /** The classes the page's count sums, where that is not every class. */
  counted?: readonly string[];
  /** The classes the page uses at all, such as for a baseline beside the count. */
  used?: readonly string[];
  sections?: ReactNode;
  facts?: ReactNode;
  detailsCollapsible?: boolean;
  actions?: ReactNode;
  queue?: boolean;
}
