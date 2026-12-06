import type { ReactNode } from "react";

import type { IconProps } from "./Icon";
import { IconTile } from "./IconTile";

export function PageHeader({
  actions,
  description,
  icon,
  meta,
  status,
  title,
}: {
  actions?: ReactNode;
  description?: ReactNode;
  icon?: IconProps["icon"];
  meta?: ReactNode[];
  status?: ReactNode;
  title: ReactNode;
}) {
  const visibleMeta = meta?.filter((item) => item != null && item !== false);
  const main = (
    <div className="ui-page-header-main">
      <div className="ui-page-header-heading">
        <h1 className="ui-page-header-title">{title}</h1>
        {status}
      </div>
      {description ? (
        <div className="ui-page-header-description">{description}</div>
      ) : null}
      {visibleMeta?.length ? (
        <ul className="ui-page-header-meta">
          {visibleMeta.map((item, index) => (
            <li className="ui-page-header-meta-item" key={index}>
              {item}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
  return (
    <div className="ui-page-header">
      {icon ? (
        <div className="ui-page-header-identity">
          <IconTile icon={icon} />
          {main}
        </div>
      ) : (
        main
      )}
      {actions != null ? (
        <div className="ui-page-header-actions">{actions}</div>
      ) : null}
    </div>
  );
}
