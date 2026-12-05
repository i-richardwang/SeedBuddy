import { ChevronDown, CircleSlash, Pause, Play, RotateCcw } from "lucide-react";

import {
  isTrainingRunActive,
  isTrainingRunResumable,
  type TrainingRun,
} from "../../domain/training/schema";
import { m } from "../../paraglide/messages";
import { Button } from "../../ui/kit/Button";
import { type DropdownItem, DropdownMenu } from "../../ui/kit/DropdownMenu";
import type { TrainingRunControl } from "./run-control";
import { TrainingRunState } from "./TrainingRunState";

export function TrainingRunMenu({
  run,
  blocked,
  control,
}: {
  run: TrainingRun;
  blocked: boolean;
  control: TrainingRunControl;
}) {
  const resumable = isTrainingRunResumable(run);
  if (!resumable && (!control.canStop || !isTrainingRunActive(run)))
    return <TrainingRunState run={run} />;

  const items: DropdownItem[] = resumable
    ? [
        run.state.status === "failed"
          ? {
              key: "retry",
              icon: RotateCcw,
              label: m.training_menu_retry(),
              disabled: blocked,
              onClick: control.resume,
            }
          : {
              key: "resume",
              icon: Play,
              label: m.training_menu_resume(),
              disabled: blocked,
              onClick: control.resume,
            },
      ]
    : [
        {
          key: "pause",
          icon: Pause,
          label: m.training_menu_pause(),
          onClick: control.pause,
        },
      ];
  if (control.canStop)
    items.push(
      { type: "divider" },
      {
        key: "cancel",
        icon: CircleSlash,
        danger: true,
        label: m.training_menu_cancel(),
        onClick: control.cancel,
      },
    );

  return (
    <DropdownMenu items={items}>
      <Button
        size="small"
        type="text"
        icon={ChevronDown}
        iconPosition="end"
        loading={control.busy}
      >
        <TrainingRunState run={run} />
      </Button>
    </DropdownMenu>
  );
}
