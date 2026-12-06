import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ActionIcon } from "./kit/ActionIcon";
import { Skeleton } from "./kit/Skeleton";
import { Text } from "./kit/Text";

interface Step {
  label: string;
  onClick?: () => unknown;
}

export function Stepper({
  previous,
  next,
  children,
}: {
  previous: Step;
  next: Step;
  children: ReactNode;
}) {
  return (
    <span className="flex flex-none items-center gap-1">
      <StepButton icon={ChevronLeft} step={previous} />
      <Text as="span" size="xs" className="whitespace-nowrap tabular-nums">
        {children}
      </Text>
      <StepButton icon={ChevronRight} step={next} />
    </span>
  );
}

export function StepperSkeleton() {
  return (
    <span aria-hidden className="flex flex-none items-center gap-1">
      <Skeleton.Button icon size="small" />
      <Skeleton.Inline width="2em" />
      <Skeleton.Button icon size="small" />
    </span>
  );
}

function StepButton({ icon, step }: { icon: LucideIcon; step: Step }) {
  return (
    <ActionIcon
      icon={icon}
      size="small"
      title={step.label}
      tooltipProps={{ placement: "bottom" }}
      disabled={!step.onClick}
      onClick={step.onClick}
    />
  );
}
