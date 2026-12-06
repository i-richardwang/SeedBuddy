import type { Treatment } from "../../domain/experiments/schema";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { TreatmentDot } from "./TreatmentDot";

export function TreatmentName({ treatment }: { treatment: Treatment }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <TreatmentDot position={treatment.position} />
      <OverflowTooltip title={treatment.name}>
        <span className="truncate">{treatment.name}</span>
      </OverflowTooltip>
    </span>
  );
}
