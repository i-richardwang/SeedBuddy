import { useState } from "react";

import { today } from "../../domain/experiments/schema";
import { createExperiment } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import {
  DesignField,
  type DesignRow,
  incompleteDesign,
  initialDesign,
  submittedDesign,
} from "./DesignField";
import {
  type ExperimentDraft,
  ExperimentFields,
  initialExperimentDraft,
} from "./ExperimentFields";
import type { ModelOption } from "./ModelField";
import { draftedMeasurement, draftForModel } from "./measurement-draft";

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
  const action = useAsyncAction({ report: "inline" });
  // The built-in model is always there.
  const [initial] = useState(
    () => models.find((model) => model.currentVersionId) ?? models[0]!,
  );
  const [modelId, setModelId] = useState(initial.id);
  const [draft, setDraft] = useState<ExperimentDraft>(() =>
    initialExperimentDraft(today(), draftForModel(initial)),
  );
  const [design, setDesign] = useState<DesignRow[]>(initialDesign);
  const [attempted, setAttempted] = useState(false);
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
      width="wide"
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          setAttempted(true);
          const { measurement: drafted, ...page } = draft;
          const measurement = draftedMeasurement(
            drafted,
            models.find((model) => model.id === modelId)!,
          );
          if (
            !measurement ||
            !page.name.trim() ||
            treatments.length === 0 ||
            incompleteDesign(design)
          )
            return;
          void action.run(
            () =>
              createExperiment({
                data: {
                  ...page,
                  measurement,
                  treatments,
                  model: modelId,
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
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <ExperimentFields
          autoFocusName
          disabled={action.busy}
          draft={draft}
          onChange={(patch) =>
            setDraft((current) => ({ ...current, ...patch }))
          }
          models={models}
          modelId={modelId}
          onModelChange={setModelId}
          designSlot={
            <DesignField
              disabled={action.busy}
              rows={design}
              showValidation={attempted}
              onChange={setDesign}
            />
          }
        />
      </Form>
    </FormDialog>
  );
}
