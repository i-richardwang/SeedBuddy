import type { ReactNode } from "react";

export interface ImageWorkbenchContext {
  back?: ReactNode;
  menu?: ReactNode;
  steps?: ReactNode;
  alert?: ReactNode;
  counted?: readonly string[];
  sections?: ReactNode;
  facts?: ReactNode;
  detailsCollapsible?: boolean;
  actions?: ReactNode;
  queue?: boolean;
}
