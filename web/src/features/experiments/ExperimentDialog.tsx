import { useState } from "react";

import {
  type Measurement,
  requiredManualClasses,
} from "../../domain/experiments/measurement";
import type { ObservationFrame } from "../../domain/experiments/read-model";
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
import { draftedMeasurement, draftOf } from "./measurement-draft";

const FORM_ID = "edit-experiment";

export function ExperimentDialog(props: {
  experiment: Experiment;
  observations: readonly ObservationFrame[];
  releases?: number;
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
  observations,
  releases = 0,
  models,
  open,
  onClose,
  afterClose,
}: {
  experiment: Experiment;
  observations: readonly ObservationFrame[];
  releases?: number;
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
        observations={observations}
        releases={releases}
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
  observations,
  releases,
  models,
  action,
  onDone,
}: {
  experiment: Experiment;
  observations: readonly ObservationFrame[];
  releases: number;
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
    measurement: draftOf(
      experiment.measurement,
      models.find((model) => model.id === experiment.modelId)!,
    ),
  }));
  const modelFixed = observations.length > 0 || releases > 0;
  const { measurement: drafted, ...page } = draft;
  const measurement = draftedMeasurement(
    drafted,
    models.find((model) => model.id === modelId)!,
  );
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
        if (!measurement || !page.name.trim()) return;
        void action.run(
          () =>
            updateExperiment({
              data: {
                experiment: experiment.id,
                ...page,
                measurement,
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
        measurementNote={
          measurement &&
          leavesManualUnanswered(
            experiment.measurement,
            measurement,
            observations,
          ) ? (
            <Alert type="warning" title={m.measurement_manual_incomplete()} />
          ) : null
        }
      />
    </Form>
  );
}

/** Whether manual counts that are complete now would lack a class the new measurement needs. */
function leavesManualUnanswered(
  from: Measurement,
  to: Measurement,
  observations: readonly ObservationFrame[],
): boolean {
  return observations.some((day) => {
    if (!day.manualCoverage) return false;
    const needed = requiredManualClasses(from, day);
    return requiredManualClasses(to, day).some(
      (name) => !needed.includes(name) && !day.manualCoverage!.includes(name),
    );
  });
}
