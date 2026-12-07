import { ArrowRightLeft, ClipboardPen, Divide } from "lucide-react";

import type { Unit } from "../../domain/experiments/read-model";
import type {
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { useDialog } from "../../ui/hooks/useDialog";
import { type SelectionAction, SelectionBar } from "../../ui/SelectionBar";
import { MoveUnitsDialog } from "./MoveUnitsDialog";
import { RecordCultureEventDialog } from "./RecordCultureEventDialog";
import { UnitBaselineDialog } from "./UnitBaselineDialog";
import { choiceSize, type UnitChoice } from "./unit-choice";

export function UnitSelectionBar({
  experiment,
  choice,
  treatments,
  observations,
  onClear,
}: {
  experiment: string;
  choice: UnitChoice;
  treatments: Treatment[];
  observations: ExperimentObservation[];
  onClear: () => void;
}) {
  // Snapshot selection on open so background refreshes do not alter the dialog target.
  const dialog = useDialog<{
    record: UnitChoice;
    baseline: UnitChoice;
    move: Unit[];
  }>();
  const size = choiceSize(choice);
  const done = () => {
    dialog.close();
    onClear();
  };
  const actions: SelectionAction[] = [
    {
      key: "record",
      icon: ClipboardPen,
      label: m.culture_event_record(),
      disabled: observations.length === 0,
      disabledReason: m.unit_selection_need_observation(),
      onClick: () => dialog.show("record", choice),
    },
    {
      key: "baseline",
      icon: Divide,
      label: m.unit_baseline(),
      disabled: observations.length < 2,
      disabledReason: m.unit_selection_need_two_observations(),
      onClick: () => dialog.show("baseline", choice),
    },
    {
      key: "move",
      icon: ArrowRightLeft,
      label: m.experiment_move_units(),
      disabled: treatments.length < 2 || !("units" in choice),
      disabledReason:
        treatments.length < 2
          ? m.unit_selection_need_two_treatments()
          : m.unit_move_page_only(),
      onClick: () => {
        if ("units" in choice) dialog.show("move", choice.units);
      },
    },
  ];

  return (
    <>
      <SelectionBar
        label={m.experiment_selection()}
        count={size}
        countLabel={m.experiment_selection_count({ count: size })}
        actions={actions}
        onClear={onClear}
      />
      {dialog.last?.key === "record" ? (
        <RecordCultureEventDialog
          experiment={experiment}
          choice={dialog.last.value}
          observations={observations}
          open={dialog.open}
          onClose={dialog.close}
          onDone={done}
        />
      ) : null}
      {dialog.last?.key === "baseline" ? (
        <UnitBaselineDialog
          experiment={experiment}
          choice={dialog.last.value}
          observations={observations}
          open={dialog.open}
          onClose={dialog.close}
          onDone={done}
        />
      ) : null}
      {dialog.last?.key === "move" ? (
        <MoveUnitsDialog
          experiment={experiment}
          units={dialog.last.value}
          treatments={treatments}
          open={dialog.open}
          onClose={dialog.close}
          onDone={done}
        />
      ) : null}
    </>
  );
}
