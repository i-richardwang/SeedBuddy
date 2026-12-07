import type { ReactNode } from "react";

import type { IconProps } from "./kit/Icon";
import { PageHeader } from "./kit/PageHeader";
import { PageHeaderSkeleton, PageSkeleton } from "./kit/PageSkeleton";
import { SectionHeader } from "./kit/SectionHeader";
import { Skeleton } from "./kit/Skeleton";
import { ShellTrail } from "./shell/Shell";

const COLUMN = "mx-auto flex w-full max-w-7xl flex-col gap-6 max-mobile:gap-4";
const WIDE_COLUMN = "flex w-full flex-col gap-6 max-mobile:gap-4";

export function Page({
  title,
  icon,
  description,
  status,
  meta,
  actions,
  wide = false,
  children,
}: {
  title: string;
  icon?: IconProps["icon"];
  description?: ReactNode;
  status?: ReactNode;
  meta?: ReactNode[];
  actions?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={wide ? WIDE_COLUMN : COLUMN}>
      <ShellTrail />
      <PageHeader
        icon={icon}
        title={title}
        description={description}
        status={status}
        meta={meta}
        actions={actions}
      />
      {children}
    </div>
  );
}

export function PageColumnSkeleton({
  wide = false,
  children,
}: {
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <PageSkeleton>
      <div className={wide ? WIDE_COLUMN : COLUMN}>{children}</div>
    </PageSkeleton>
  );
}

export function PageSection({
  title,
  extra,
  children,
}: {
  title: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={title} extra={extra} />
      {children}
    </section>
  );
}

export function PageSectionSkeleton({ children }: { children: ReactNode }) {
  return (
    <section aria-hidden className="flex flex-col gap-3">
      <Skeleton.Text size="lg" width="8em" />
      {children}
    </section>
  );
}

const SETTINGS_COLUMN =
  "mx-auto flex w-full max-w-5xl flex-col gap-6 pb-12 max-mobile:gap-4";

export function SettingsPage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={SETTINGS_COLUMN}>
      <PageHeader title={title} />
      {children}
    </div>
  );
}

export function SettingsPageSkeleton({ children }: { children: ReactNode }) {
  return (
    <PageSkeleton>
      <div className={SETTINGS_COLUMN}>
        <PageHeaderSkeleton />
        {children}
      </div>
    </PageSkeleton>
  );
}
