import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { Icon } from "./Icon";

interface DisclosureProps {
  children: ReactNode;
  /** One line under the heading, shown with the content. */
  description?: ReactNode;
  title: ReactNode;
}

/**
 * Folds read-only detail (charts, parameters, provenance) behind a compact heading inside a Card, Drawer or page section.
 * For editable fields use `Form.Group`, which carries fieldset semantics.
 */
export function Disclosure({ children, description, title }: DisclosureProps) {
  return (
    <Collapsible.Root className="ui-disclosure" render={<section />}>
      <h3 className="ui-disclosure-heading">
        <Collapsible.Trigger className="ui-disclosure-trigger">
          <span className="ui-disclosure-title">{title}</span>
          <Icon
            aria-hidden
            className="ui-disclosure-indicator"
            icon={ChevronRight}
            size={14}
          />
        </Collapsible.Trigger>
      </h3>
      <Collapsible.Panel className="ui-disclosure-panel">
        <div className="ui-disclosure-body">
          {description != null ? (
            <p className="ui-disclosure-description">{description}</p>
          ) : null}
          {children}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
