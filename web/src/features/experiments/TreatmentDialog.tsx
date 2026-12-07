import { useState } from "react";

import {
  type Treatment,
  treatmentNameSchema,
} from "../../domain/experiments/schema";
import { createTreatment, updateTreatment } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Input, TextArea } from "../../ui/kit/Input";
import {
  FactorField,
  factorDraft,
  incompleteFactor,
  submittedFactor,
} from "./FactorField";
import { DEFAULT_REPLICATES, ReplicatesField } from "./ReplicatesField";

const FORM_ID = "treatment";

export function TreatmentDialog(props: {
  experiment: string;
  treatment: Treatment | null;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <TreatmentDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function TreatmentDialogSession({
  experiment,
  treatment,
  open,
  onClose,
  afterClose,
}: {
  experiment: string;
  treatment: Treatment | null;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const creating = treatment === null;
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        creating
          ? m.treatment_new()
          : m.treatment_edit({ name: treatment.name })
      }
      okText={
        creating
          ? m.experiment_design_add_treatment()
          : m.experiment_save_changes()
      }
      formId={FORM_ID}
      busy={action.busy}
    >
      <TreatmentForm
        experiment={experiment}
        treatment={treatment}
        action={action}
        onDone={onClose}
      />
    </FormDialog>
  );
}

function TreatmentForm({
  experiment,
  treatment,
  action,
  onDone,
}: {
  experiment: string;
  treatment: Treatment | null;
  action: AsyncAction;
  onDone: () => void;
}) {
  const [name, setName] = useState(treatment?.name ?? "");
  const [factor, setFactor] = useState(factorDraft(treatment?.factor ?? null));
  const [note, setNote] = useState(treatment?.note ?? "");
  const [replicates, setReplicates] = useState(DEFAULT_REPLICATES);
  const [attempted, setAttempted] = useState(false);
  const creating = treatment === null;
  const failureTitle = creating
    ? m.treatment_not_added()
    : m.treatment_not_saved();

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (
          incompleteFactor(factor) ||
          !treatmentNameSchema.safeParse(name).success
        )
          return;
        const draft = {
          name: name.trim(),
          factor: submittedFactor(factor),
          note,
        };
        void action.run(
          () =>
            creating
              ? createTreatment({
                  data: { experiment, ...draft, replicates },
                })
              : updateTreatment({
                  data: { experiment, treatment: treatment.id, ...draft },
                }),
          failureTitle,
          {
            onSuccess: onDone,
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <Form.Field
        name="name"
        label={m.name_label({ kind: "thing" })}
        required
        validate={(value) =>
          treatmentNameSchema.safeParse(String(value ?? "")).success
            ? null
            : m.treatment_name_required()
        }
      >
        <Input
          autoFocus
          disabled={action.busy}
          placeholder={m.treatment_name_placeholder()}
          value={name}
          onValueChange={setName}
        />
      </Form.Field>
      {creating ? (
        <ReplicatesField
          disabled={action.busy}
          value={replicates}
          onChange={setReplicates}
        />
      ) : null}
      <div className="grid gap-4 mobile:grid-cols-3">
        <FactorField
          disabled={action.busy}
          factor={factor}
          showValidation={attempted}
          onChange={setFactor}
        />
      </div>
      <Form.Field label={m.note_label()}>
        <TextArea
          disabled={action.busy}
          value={note}
          autoSize={{ minRows: 1, maxRows: 4 }}
          onChange={(event) => setNote(event.target.value)}
        />
      </Form.Field>
    </Form>
  );
}
