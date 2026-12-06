import { useState } from "react";

import type { Unit } from "../../domain/experiments/read-model";
import type { Treatment } from "../../domain/experiments/schema";
import { updateUnitsTreatment } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { TreatmentField } from "./TreatmentField";

const FORM_ID = "move-units";

export function MoveUnitsDialog(props: {
  experiment: string;
  units: Unit[];
  treatments: Treatment[];
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <MoveUnitsDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function MoveUnitsDialogSession({
  experiment,
  units,
  treatments,
  open,
  onClose,
  onDone,
  afterClose,
}: {
  experiment: string;
  units: Unit[];
  treatments: Treatment[];
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.experiment_move_units_title({ count: units.length })}
      okText={m.experiment_move_units_action({ count: units.length })}
      formId={FORM_ID}
      busy={action.busy}
    >
      <MoveForm
        experiment={experiment}
        units={units}
        treatments={treatments}
        action={action}
        onDone={onDone}
      />
    </FormDialog>
  );
}

function MoveForm({
  experiment,
  units,
  treatments,
  action,
  onDone,
}: {
  experiment: string;
  units: Unit[];
  treatments: Treatment[];
  action: AsyncAction;
  onDone: () => void;
}) {
  const shared = units.every((unit) => unit.treatment === units[0]?.treatment)
    ? units[0]?.treatment
    : undefined;
  const [treatment, setTreatment] = useState(
    () =>
      treatments.find((item) => item.id !== shared)?.id ??
      treatments[0]?.id ??
      "",
  );

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        if (treatment === "" || units.length === 0) return;
        void action.run(
          () =>
            updateUnitsTreatment({
              data: {
                experiment,
                units: units.map((unit) => unit.id),
                treatment,
              },
            }),
          m.experiment_treatment_not_changed(),
          {
            onSuccess: onDone,
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <TreatmentField
        disabled={action.busy}
        treatments={treatments}
        value={treatment}
        onChange={setTreatment}
      />
    </Form>
  );
}
