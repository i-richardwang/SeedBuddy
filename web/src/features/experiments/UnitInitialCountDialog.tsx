import { useState } from "react";

import { MAX_INITIAL_COUNT } from "../../domain/experiments/measurement";
import { updateUnitInitialCounts } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { InputNumber } from "../../ui/kit/Input";
import { toast } from "../../ui/kit/Toast";
import { formatCount } from "../../ui/numbers";
import {
  choiceSelection,
  choiceSize,
  type UnitChoice,
  unlessChanged,
} from "./unit-choice";

const FORM_ID = "unit-initial-count";

interface UnitInitialCountDialogProps {
  experiment: string;
  /** What a unit without its own count starts from. */
  defaultInitialCount: number;
  choice: UnitChoice;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}

export function UnitInitialCountDialog(props: UnitInitialCountDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <UnitInitialCountDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function UnitInitialCountDialogSession({
  open,
  onClose,
  afterClose,
  ...form
}: UnitInitialCountDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const count = choiceSize(form.choice);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        count > 1
          ? m.unit_initial_count_units_title({ count })
          : m.unit_initial_count()
      }
      okText={m.unit_initial_count_save()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <InitialCountForm {...form} action={action} />
    </FormDialog>
  );
}

function InitialCountForm({
  experiment,
  defaultInitialCount,
  choice,
  action,
  onDone,
}: Omit<UnitInitialCountDialogProps, "open" | "onClose"> & {
  action: AsyncAction;
}) {
  const [initialCount, setInitialCount] = useState(() => {
    if (!("units" in choice)) return null;
    const [unit, ...others] = choice.units;
    const own = unit?.initialCount ?? null;
    return others.every((other) => other.initialCount === own) ? own : null;
  });

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(
          () =>
            unlessChanged(
              updateUnitInitialCounts({
                data: {
                  experiment,
                  units: choiceSelection(choice),
                  initialCount,
                },
              }),
            ),
          m.unit_initial_count_not_saved(),
          {
            onSuccess: (result) => {
              if (result === "changed") {
                toast.error({
                  title: m.unit_initial_count_not_saved(),
                  description: m.culture_event_units_changed(),
                });
              } else {
                toast.success(m.unit_initial_count_saved());
              }
              onDone();
            },
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <Form.Field
        label={m.unit_initial_count()}
        desc={m.unit_initial_count_description({
          count: formatCount(defaultInitialCount),
        })}
      >
        <InputNumber
          className="w-32"
          min={1}
          max={MAX_INITIAL_COUNT}
          step={1}
          disabled={action.busy}
          placeholder={formatCount(defaultInitialCount)}
          value={initialCount}
          onChange={setInitialCount}
        />
      </Form.Field>
    </Form>
  );
}
