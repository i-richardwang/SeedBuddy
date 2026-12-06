import type { ReactNode } from "react";

import type { IconProps } from "./kit/Icon";
import { PageHeader } from "./kit/PageHeader";
import { PageHeaderSkeleton, PageSkeleton } from "./kit/PageSkeleton";
import { type Preview, PreviewLayout } from "./kit/PreviewLayout";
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
  preview,
  wide = false,
  children,
}: {
  title: string;
  icon?: IconProps["icon"];
  description?: ReactNode;
  status?: ReactNode;
  meta?: ReactNode[];
  actions?: ReactNode;
  preview?: Preview | null;
  wide?: boolean;
  children: ReactNode;
}) {
  const column = (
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
  return preview === undefined ? (
    column
  ) : (
    <PreviewLayout preview={preview}>{column}</PreviewLayout>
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

const SETTINGS_COLUMN = "mx-auto flex w-full max-w-5xl flex-col gap-9 pb-26";

export function SettingsPage({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={SETTINGS_COLUMN}>
      <div className="flex flex-col gap-6 pt-3">
        <PageHeader title={title} actions={actions} />
        <hr className="border-border-secondary" />
      </div>
      {children}
    </div>
  );
}

export function SettingsPageSkeleton({ children }: { children: ReactNode }) {
  return (
    <PageSkeleton>
      <div className={SETTINGS_COLUMN}>
        <div aria-hidden className="flex flex-col gap-6 pt-3">
          <PageHeaderSkeleton />
          <hr className="border-border-secondary" />
        </div>
        {children}
      </div>
    </PageSkeleton>
  );
}
