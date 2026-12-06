import { useState } from "react";

import type { Treatment } from "../../domain/experiments/schema";
import { createReplicates } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { ReplicatesField } from "./ReplicatesField";

const FORM_ID = "add-replicates";

export function ReplicatesDialog(props: {
  experiment: string;
  treatment: Treatment;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <ReplicatesDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function ReplicatesDialogSession({
  experiment,
  treatment,
  open,
  onClose,
  afterClose,
}: {
  experiment: string;
  treatment: Treatment;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [replicates, setReplicates] = useState(1);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.treatment_add_replicates({ name: treatment.name })}
      okText={m.treatment_add_replicates_action({ count: replicates })}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(
            () =>
              createReplicates({
                data: { experiment, treatment: treatment.id, replicates },
              }),
            m.treatment_replicates_not_added(),
            {
              onSuccess: onClose,
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <ReplicatesField
          disabled={action.busy}
          value={replicates}
          onChange={setReplicates}
        />
      </Form>
    </FormDialog>
  );
}
