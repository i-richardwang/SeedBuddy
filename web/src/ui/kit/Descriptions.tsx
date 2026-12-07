import { createContext, type ReactNode, use } from "react";

import { cn } from "./cn";
import { Skeleton } from "./Skeleton";

const COLUMNS = {
  2: "ui-descriptions-columns",
  3: "ui-descriptions-columns ui-descriptions-columns-3",
} as const;

const Paired = createContext(false);

export function Descriptions({
  children,
  columns,
  justified,
}: {
  children: ReactNode;
  /** Maximum number of label–value pairs per row. */
  columns?: keyof typeof COLUMNS;
  justified?: boolean;
}) {
  return (
    <dl
      className={cn(
        "ui-descriptions",
        justified && "ui-descriptions-justified",
        columns && COLUMNS[columns],
      )}
    >
      <Paired value={columns !== undefined}>{children}</Paired>
    </dl>
  );
}

export function DescriptionsItem({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) {
  const pair = (
    <>
      <dt className="ui-descriptions-label">{label}</dt>
      <dd className="ui-descriptions-value">{children}</dd>
    </>
  );
  return use(Paired) ? (
    <div className="ui-descriptions-pair">{pair}</div>
  ) : (
    pair
  );
}

const VALUE_WIDTHS = ["8em", "5em", "11em"] as const;

export function DescriptionsSkeleton({
  justified,
  rows,
}: {
  justified?: boolean;
  rows: number;
}) {
  return (
    <div aria-hidden>
      <Descriptions justified={justified}>
        {Array.from({ length: rows }, (_, index) => (
          <DescriptionsItem key={index} label={<Skeleton.Inline width="4em" />}>
            <Skeleton.Inline
              width={
                justified ? "2em" : VALUE_WIDTHS[index % VALUE_WIDTHS.length]!
              }
            />
          </DescriptionsItem>
        ))}
      </Descriptions>
    </div>
  );
}
