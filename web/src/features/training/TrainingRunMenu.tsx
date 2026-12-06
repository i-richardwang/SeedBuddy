import { ChevronDown, CircleSlash, Pause, Play, RotateCcw } from "lucide-react";

import { identifierLabel } from "../../domain/identifiers/schema";
import {
  isTrainingRunActive,
  isTrainingRunResumable,
  type TrainingRun,
} from "../../domain/training/schema";
import { m } from "../../paraglide/messages";
import { RowMenu } from "../../ui/ActionsMenu";
import { Button } from "../../ui/kit/Button";
import { type DropdownItem, DropdownMenu } from "../../ui/kit/DropdownMenu";
import type { TrainingRunControl } from "./run-control";
import { TrainingRunState } from "./TrainingRunState";

function trainingRunMenuItems(
  run: TrainingRun,
  control: TrainingRunControl,
  blocked: boolean,
): DropdownItem[] {
  const resumable = isTrainingRunResumable(run);
  if (!resumable && (!control.canStop || !isTrainingRunActive(run))) return [];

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
  return items;
}

export function TrainingRunMenu({
  run,
  blocked,
  control,
  trigger = "status",
}: {
  run: TrainingRun;
  blocked: boolean;
  control: TrainingRunControl;
  trigger?: "status" | "row";
}) {
  const items = trainingRunMenuItems(run, control, blocked);
  if (trigger === "row") {
    if (items.length === 0) return null;
    return (
      <RowMenu
        label={m.item_actions({ name: identifierLabel(run.id) })}
        items={items}
        busy={control.busy}
      />
    );
  }
  if (items.length === 0) return <TrainingRunState run={run} />;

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
