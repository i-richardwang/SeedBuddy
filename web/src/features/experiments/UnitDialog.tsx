import { useState } from "react";

import type { Unit } from "../../domain/experiments/read-model";
import type { Treatment } from "../../domain/experiments/schema";
import { updateUnit } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { TreatmentField } from "./TreatmentField";

const FORM_ID = "edit-unit";

export function UnitDialog(props: {
  experiment: string;
  unit: Unit;
  treatments: Treatment[];
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => <UnitDialogSession {...props} afterClose={afterClose} />}
    </DialogSession>
  );
}

function UnitDialogSession({
  experiment,
  unit,
  treatments,
  open,
  onClose,
  afterClose,
}: {
  experiment: string;
  unit: Unit;
  treatments: Treatment[];
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.unit_edit()}
      okText={m.experiment_save_changes()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <UnitForm
        experiment={experiment}
        unit={unit}
        treatments={treatments}
        action={action}
        onDone={onClose}
      />
    </FormDialog>
  );
}

function UnitForm({
  experiment,
  unit,
  treatments,
  action,
  onDone,
}: {
  experiment: string;
  unit: Unit;
  treatments: Treatment[];
  action: AsyncAction;
  onDone: () => void;
}) {
  const [code, setCode] = useState(unit.code);
  const [treatment, setTreatment] = useState(unit.treatment);

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        if (code.trim() === "") return;
        void action.run(
          () =>
            updateUnit({
              data: { experiment, unit: unit.id, code, treatment },
            }),
          m.unit_not_saved(),
          {
            onSuccess: onDone,
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <Form.Field
        name="code"
        label={m.unit_code_label()}
        required
        validate={(value) =>
          String(value ?? "").trim() === "" ? m.unit_code_required() : null
        }
      >
        <Input
          autoFocus
          disabled={action.busy}
          value={code}
          onValueChange={setCode}
        />
      </Form.Field>
      {treatments.length > 1 ? (
        <TreatmentField
          disabled={action.busy}
          treatments={treatments}
          value={treatment}
          onChange={setTreatment}
        />
      ) : null}
    </Form>
  );
}
