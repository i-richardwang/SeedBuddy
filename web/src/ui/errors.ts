import { type BusinessFailure, businessFailureSchema } from "../domain/errors";
import {
  imageAlreadyUsedDetailsSchema,
  overtakenUnitsDetailsSchema,
} from "../domain/experiments/errors";
import { m } from "../paraglide/messages";
import { formatDay } from "./Day";
import { formatList } from "./lists";

type Label = (details: BusinessFailure["details"]) => string | null;

const BUSINESS_ERROR_LABELS: ReadonlyMap<string, Label> = new Map<
  string,
  Label
>([
  ["training_run_conflict", () => m.error_training_conflict()],
  ["training_control_forbidden", () => m.training_control_forbidden()],
  ["training_artifact_invalid", () => m.error_training_artifact()],
  ["sample_split_locked", () => m.corpus_split_locked()],
  ["sample_model_mismatch", () => m.error_sample_model()],
  ["model_name_taken", () => m.error_model_id_taken()],
  ["version_lifecycle_conflict", () => m.version_lifecycle_conflict()],
  ["model_usage_conflict", () => m.error_model_in_use()],
  ["experiment_observation_image_conflict", imageAlreadyUsed],
  ["experiment_archived", () => m.error_experiment_archived()],
  ["manual_reading_conflict", overtaken(m.error_manual_reading_overtaken)],
  ["observation_image_conflict", overtaken(m.error_unit_photo_overtaken)],
  ["experiment_released", () => m.error_experiment_released()],
  ["release_without_records", () => m.error_release_without_records()],
  ["tag_conflict", () => m.error_tag_conflict()],
  ["experiment_retired_pin", () => m.error_experiment_retired_pin()],
  ["experiment_model_conflict", () => m.error_experiment_model_locked()],
  ["experiment_sample_source", () => m.error_experiment_sample_source()],
  ["experiment_records_conflict", () => m.error_experiment_has_records()],
  ["user_account_conflict", () => m.error_user_rejected()],
  ["worker_name_taken", () => m.error_worker_name_taken()],
  ["worker_owner_conflict", () => m.error_worker_owner_conflict()],
]);

function imageAlreadyUsed(details: BusinessFailure["details"]): string | null {
  const parsed = imageAlreadyUsedDetailsSchema.safeParse(details);
  if (!parsed.success) return null;
  const images = formatList(
    parsed.data.images.map((image) =>
      m.error_image_already_used_item({
        file: image.filename,
        unit: image.unit,
        day: formatDay(image.observedOn),
      }),
    ),
  );
  return m.error_image_already_used({ images });
}

function overtaken(label: (inputs: { units: string }) => string): Label {
  return (details) => {
    const parsed = overtakenUnitsDetailsSchema.safeParse(details);
    return parsed.success
      ? label({
          units: formatList(parsed.data.overtaken.map(({ code }) => code)),
        })
      : null;
  };
}

/** Whether a write was refused because someone else had changed what it would replace. */
export function isOvertaken(error: unknown): boolean {
  const failure = businessFailureSchema.safeParse(error);
  return (
    failure.success &&
    overtakenUnitsDetailsSchema.safeParse(failure.data.details).success
  );
}

/** RPC failures arrive as plain validated objects rather than Error instances. */
export function errorMessage(error: unknown): string {
  const failure = businessFailureSchema.safeParse(error);
  if (failure.success) {
    const { code, category, details } = failure.data;
    const label = BUSINESS_ERROR_LABELS.get(code)?.(details);
    if (label) return label;
    return {
      forbidden: m.error_forbidden,
      not_found: m.error_not_found,
      conflict: m.error_conflict,
      invalid_request: m.error_invalid_request,
    }[category]();
  }
  return error instanceof Error ? error.message : String(error);
}
