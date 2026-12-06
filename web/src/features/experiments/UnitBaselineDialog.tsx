import { useState } from "react";

import { firstObservation } from "../../domain/experiments/analysis";
import type { BaselineDay } from "../../domain/experiments/read-model";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { updateUnitBaselines } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { toast } from "../../ui/kit/Toast";
import { formatCount } from "../../ui/numbers";
import { baselineGapLabel, observationLabel } from "./labels";
import {
  choiceSelection,
  choiceSize,
  type UnitChoice,
  unlessChanged,
} from "./unit-choice";

const FORM_ID = "unit-baseline";

export function UnitBaselineDialog(props: {
  experiment: string;
  choice: UnitChoice;
  /** Non-empty; must be in experiment order. */
  observations: ExperimentObservation[];
  days?: ReadonlyMap<string, BaselineDay>;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <UnitBaselineDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function UnitBaselineDialogSession({
  experiment,
  choice,
  observations,
  days,
  open,
  onClose,
  onDone,
  afterClose,
}: {
  experiment: string;
  choice: UnitChoice;
  observations: ExperimentObservation[];
  days?: ReadonlyMap<string, BaselineDay>;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const count = choiceSize(choice);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        count > 1 ? m.unit_baseline_units_title({ count }) : m.unit_baseline()
      }
      okText={
        count > 1
          ? m.unit_baseline_save_units({ count })
          : m.unit_baseline_save_single()
      }
      formId={FORM_ID}
      busy={action.busy}
    >
      <BaselineForm
        experiment={experiment}
        choice={choice}
        observations={observations}
        days={days}
        action={action}
        onDone={onDone}
      />
    </FormDialog>
  );
}

export function optionLabel(
  observation: ExperimentObservation,
  first: ExperimentObservation,
  days: ReadonlyMap<string, BaselineDay> | undefined,
): string {
  const day =
    observation.id === first.id
      ? m.unit_baseline_first({ day: observationLabel(observation) })
      : observationLabel(observation);
  const baseline = days?.get(observation.id);
  const detail = baseline?.gap
    ? baselineGapLabel(baseline.gap)
    : baseline?.count != null
      ? formatCount(baseline.count)
      : null;
  return detail === null ? day : m.unit_baseline_option({ day, detail });
}

function BaselineForm({
  experiment,
  choice,
  observations,
  days,
  action,
  onDone,
}: {
  experiment: string;
  choice: UnitChoice;
  observations: ExperimentObservation[];
  days: ReadonlyMap<string, BaselineDay> | undefined;
  action: AsyncAction;
  onDone: () => void;
}) {
  const earliest = firstObservation(observations)!;
  const first = earliest.id;
  const [observation, setObservation] = useState(() => {
    if (!("units" in choice)) return first;
    const [unit, ...others] = choice.units;
    const named = unit?.baseline ?? null;
    return others.every((other) => other.baseline === named)
      ? (named ?? first)
      : first;
  });

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(
          () =>
            unlessChanged(
              updateUnitBaselines({
                data: {
                  experiment,
                  units: choiceSelection(choice),
                  // null clears the override so the unit uses the first observation.
                  observation: observation === first ? null : observation,
                },
              }),
            ),
          m.unit_baseline_not_saved(),
          {
            onSuccess: (result) => {
              if (result === "changed") {
                toast.error({
                  title: m.unit_baseline_not_saved(),
                  description: m.culture_event_units_changed(),
                });
              } else {
                toast.success(m.unit_baseline_saved());
              }
              onDone();
            },
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <Form.Field
        label={m.observation_label()}
        desc={m.unit_baseline_description()}
      >
        <Select
          disabled={action.busy}
          options={observations.map((item) => ({
            label: optionLabel(item, earliest, days),
            value: item.id,
          }))}
          value={observation}
          onChange={setObservation}
        />
      </Form.Field>
    </Form>
  );
}
