import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ActionIcon } from "./kit/ActionIcon";
import { Skeleton } from "./kit/Skeleton";
import { Text } from "./kit/Text";

interface Step {
  hotkey?: string;
  label: string;
  onClick?: () => unknown;
}

export function Stepper({
  label,
  previous,
  next,
  children,
}: {
  label?: string;
  previous: Step;
  next: Step;
  children: ReactNode;
}) {
  return (
    <span className="flex flex-none items-center gap-1">
      {label ? (
        <Text
          as="span"
          size="xs"
          type="tertiary"
          className="me-1 whitespace-nowrap"
        >
          {label}
        </Text>
      ) : null}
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
      tooltipProps={{ hotkey: step.hotkey }}
      disabled={!step.onClick}
      onClick={step.onClick}
    />
  );
}
