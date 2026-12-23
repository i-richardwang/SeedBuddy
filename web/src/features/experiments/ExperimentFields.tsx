import type { ReactNode } from "react";

import type {
  CalendarDay,
  ExperimentSetup,
} from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Form } from "../../ui/kit/Form";
import { Input, TextArea } from "../../ui/kit/Input";
import { Switch } from "../../ui/kit/Switch";
import { DayField } from "./DayField";
import { MeasurementFields } from "./MeasurementFields";
import { ModelField, type ModelOption } from "./ModelField";
import { draftForModel, type MeasurementDraft } from "./measurement-draft";

export type ExperimentDraft = Pick<
  ExperimentSetup,
  | "name"
  | "plantMaterial"
  | "explantType"
  | "baseMedium"
  | "notes"
  | "inoculatedOn"
  | "countsUnclear"
  | "syncSamples"
> & { measurement: MeasurementDraft };

export function ExperimentFields({
  disabled,
  draft,
  onChange,
  models,
  modelId,
  onModelChange,
  modelFixed = false,
  autoFocusName = false,
  defaultCultureOpen = false,
  defaultAnalysisOpen = false,
  designSlot,
  measurementNote,
}: {
  disabled: boolean;
  draft: ExperimentDraft;
  onChange: (patch: Partial<ExperimentDraft>) => void;
  models: readonly ModelOption[];
  modelId: string;
  onModelChange: (modelId: string) => void;
  modelFixed?: boolean;
  autoFocusName?: boolean;
  defaultCultureOpen?: boolean;
  defaultAnalysisOpen?: boolean;
  designSlot?: ReactNode;
  /** What the drafted measurement would do to existing records. */
  measurementNote?: ReactNode;
}) {
  const model = models.find((option) => option.id === modelId);
  const measure = (patch: Partial<MeasurementDraft>) =>
    onChange({ measurement: { ...draft.measurement, ...patch } });
  return (
    <>
      <Form.Field
        name="name"
        label={m.name_label({ kind: "thing" })}
        required
        validate={(value) =>
          String(value ?? "").trim() === ""
            ? m.experiment_field_name_required()
            : null
        }
      >
        <Input
          autoFocus={autoFocusName}
          disabled={disabled}
          value={draft.name}
          placeholder={m.experiment_field_name_placeholder()}
          onValueChange={(name) => onChange({ name })}
        />
      </Form.Field>
      <div className="grid gap-4 mobile:grid-cols-2">
        <ModelField
          hint={modelFixed ? m.experiment_model_fixed() : undefined}
          models={models}
          value={modelId}
          onChange={(next) => {
            onModelChange(next);
            measure(
              draftForModel(
                models.find((option) => option.id === next)!,
                draft.measurement,
              ),
            );
          }}
          disabled={disabled || modelFixed}
        />
        <DayField
          label={m.inoculated_label()}
          disabled={disabled}
          value={draft.inoculatedOn}
          onChange={(inoculatedOn) => onChange({ inoculatedOn })}
        />
      </div>
      {designSlot}
      {model ? (
        <MeasurementFields
          disabled={disabled}
          model={model}
          value={draft.measurement}
          onChange={measure}
        />
      ) : null}
      {measurementNote}
      <Form.Group
        collapsible
        defaultOpen={defaultCultureOpen}
        title={m.experiment_group_culture()}
      >
        <div className="grid gap-4 mobile:grid-cols-2">
          <Form.Field
            name="plantMaterial"
            label={m.experiment_field_plant_material()}
          >
            <Input
              disabled={disabled}
              value={draft.plantMaterial}
              placeholder={m.experiment_field_plant_material_placeholder()}
              onValueChange={(plantMaterial) => onChange({ plantMaterial })}
            />
          </Form.Field>
          <Form.Field name="explantType" label={m.explant_type_label()}>
            <Input
              disabled={disabled}
              value={draft.explantType}
              placeholder={m.experiment_field_explant_type_placeholder()}
              onValueChange={(explantType) => onChange({ explantType })}
            />
          </Form.Field>
        </div>
        <Form.Field name="baseMedium" label={m.base_medium_label()}>
          <Input
            disabled={disabled}
            value={draft.baseMedium}
            placeholder={m.experiment_field_base_medium_placeholder()}
            onValueChange={(baseMedium) => onChange({ baseMedium })}
          />
        </Form.Field>
        <Form.Field name="notes" label={m.experiment_field_notes()}>
          <TextArea
            disabled={disabled}
            value={draft.notes}
            autoSize={{ minRows: 2, maxRows: 6 }}
            onChange={(event) => onChange({ notes: event.target.value })}
          />
        </Form.Field>
      </Form.Group>
      <Form.Group
        collapsible
        defaultOpen={defaultAnalysisOpen}
        title={m.experiment_group_analysis()}
      >
        <Form.Field
          layout="horizontal"
          label={m.experiment_field_counts_unclear()}
          desc={m.experiment_field_counts_unclear_description()}
        >
          <Switch
            size="small"
            checked={draft.countsUnclear}
            disabled={disabled}
            onChange={(countsUnclear) => onChange({ countsUnclear })}
          />
        </Form.Field>
        <Form.Field
          layout="horizontal"
          label={m.experiment_field_sync_samples()}
          desc={m.experiment_field_sync_samples_description()}
        >
          <Switch
            size="small"
            checked={draft.syncSamples}
            disabled={disabled}
            onChange={(syncSamples) => onChange({ syncSamples })}
          />
        </Form.Field>
      </Form.Group>
    </>
  );
}

export function initialExperimentDraft(
  inoculatedOn: CalendarDay,
  measurement: MeasurementDraft,
): ExperimentDraft {
  return {
    name: "",
    plantMaterial: "",
    explantType: "",
    baseMedium: "",
    notes: "",
    inoculatedOn,
    countsUnclear: false,
    syncSamples: false,
    measurement,
  };
}
