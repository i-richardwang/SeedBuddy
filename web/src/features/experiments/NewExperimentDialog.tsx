import { useState } from "react";

import { today } from "../../domain/experiments/schema";
import { createExperiment } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Form } from "../../ui/kit/Form";
import {
  DesignField,
  type DesignRow,
  incompleteDesign,
  initialDesign,
  submittedDesign,
} from "./DesignField";
import { ExperimentFields, readExperimentFields } from "./ExperimentFields";
import { ModelField, type ModelOption } from "./ModelField";

const FORM_ID = "new-experiment";

interface NewExperimentDialogProps {
  models: ModelOption[];
  open: boolean;
  onClose: () => void;
}

export function NewExperimentDialog(props: NewExperimentDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <NewExperimentSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function NewExperimentSession({
  models,
  open,
  onClose,
  afterClose,
}: NewExperimentDialogProps & { afterClose: () => void }) {
  const navigateAfterWrite = useNavigateAfterWrite();
  const action = useAsyncAction();
  const [inoculatedOn, setInoculatedOn] = useState(today);
  const [countsUnclear, setCountsUnclear] = useState(false);
  const [design, setDesign] = useState<DesignRow[]>(initialDesign);
  const [modelId, setModelId] = useState(
    () =>
      models.find((model) => model.currentVersionId)?.id ?? models[0]?.id ?? "",
  );
  const treatments = submittedDesign(design);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.experiment_new()}
      okText={m.experiment_start()}
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={
        !modelId || treatments.length === 0 || incompleteDesign(design)
      }
      width="wide"
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          if (!modelId || treatments.length === 0 || incompleteDesign(design))
            return;
          const form = new FormData(event.currentTarget);
          void action.run(
            () =>
              createExperiment({
                data: {
                  ...readExperimentFields(form),
                  inoculatedOn,
                  countsUnclear,
                  treatments,
                  modelId,
                },
              }),
            m.experiment_not_started(),
            {
              invalidate: false,
              onSuccess: async (experiment) => {
                onClose();
                await navigateAfterWrite({
                  to: "/experiments/$experiment",
                  params: { experiment: experiment.id },
                });
              },
            },
          );
        }}
      >
        <ExperimentFields
          disabled={action.busy}
          inoculatedOn={inoculatedOn}
          onInoculatedOnChange={setInoculatedOn}
          countsUnclear={countsUnclear}
          onCountsUnclearChange={setCountsUnclear}
        />
        <ModelField
          models={models}
          value={modelId}
          onChange={setModelId}
          disabled={action.busy}
        />
        <DesignField
          disabled={action.busy}
          rows={design}
          onChange={setDesign}
        />
      </Form>
    </FormDialog>
  );
}
