import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

interface TabsItem<Key extends string> {
  key: Key;
  disabled?: boolean;
  label: ReactNode;
}

interface TabsProps<Key extends string> {
  activeKey: Key;
  "aria-label"?: string;
  extra?: ReactNode;
  items: TabsItem<Key>[];
  onChange: (key: Key) => void;
}

export function Tabs<Key extends string>({
  "aria-label": label,
  activeKey,
  extra,
  items,
  onChange,
}: TabsProps<Key>) {
  return (
    <BaseTabs.Root
      className="ui-tabs"
      value={activeKey}
      onValueChange={(next: Key | null) => {
        if (next != null) onChange(next);
      }}
    >
      <div className="ui-tabs-bar">
        <BaseTabs.List aria-label={label} className="ui-tabs-list">
          <BaseTabs.Indicator
            renderBeforeHydration
            className="ui-tabs-indicator"
          />
          {items.map((item) => (
            <BaseTabs.Tab
              key={item.key}
              className="ui-tabs-tab"
              value={item.key}
              disabled={item.disabled}
            >
              {item.label}
            </BaseTabs.Tab>
          ))}
        </BaseTabs.List>
        {extra ? <div className="ui-tabs-extra">{extra}</div> : null}
      </div>
    </BaseTabs.Root>
  );
}
