import { useState } from "react";

import type { Experiment } from "../../domain/experiments/schema";
import { updateExperiment } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { type ExperimentDraft, ExperimentFields } from "./ExperimentFields";
import type { ModelOption } from "./ModelField";

const FORM_ID = "edit-experiment";

export function ExperimentDialog(props: {
  experiment: Experiment;
  modelFixed: boolean;
  models: ModelOption[];
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <ExperimentDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function ExperimentDialogSession({
  experiment,
  modelFixed,
  models,
  open,
  onClose,
  afterClose,
}: {
  experiment: Experiment;
  modelFixed: boolean;
  models: ModelOption[];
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
      title={m.experiment_edit_heading()}
      okText={m.experiment_save_changes()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <EditExperimentForm
        modelFixed={modelFixed}
        experiment={experiment}
        models={models}
        action={action}
        onDone={onClose}
      />
    </FormDialog>
  );
}

function EditExperimentForm({
  experiment,
  modelFixed,
  models,
  action,
  onDone,
}: {
  experiment: Experiment;
  modelFixed: boolean;
  models: ModelOption[];
  action: AsyncAction;
  onDone: () => void;
}) {
  const [modelId, setModelId] = useState(experiment.modelId);
  const [draft, setDraft] = useState<ExperimentDraft>(() => ({
    name: experiment.name,
    plantMaterial: experiment.plantMaterial,
    explantType: experiment.explantType,
    baseMedium: experiment.baseMedium,
    notes: experiment.notes,
    inoculatedOn: experiment.inoculatedOn,
    countsUnclear: experiment.countsUnclear,
  }));
  const hasCultureOrNotes = Boolean(
    experiment.plantMaterial ||
    experiment.explantType ||
    experiment.baseMedium ||
    experiment.notes,
  );
  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft.name.trim()) return;
        void action.run(
          () =>
            updateExperiment({
              data: {
                experiment: experiment.id,
                ...draft,
                ...(!modelFixed && { model: modelId }),
              },
            }),
          m.experiment_not_saved(),
          {
            onSuccess: onDone,
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <ExperimentFields
        disabled={action.busy}
        draft={draft}
        onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        models={models}
        modelId={modelId}
        onModelChange={setModelId}
        modelFixed={modelFixed}
        defaultCultureOpen={hasCultureOrNotes}
        defaultAnalysisOpen={experiment.countsUnclear}
      />
    </Form>
  );
}
