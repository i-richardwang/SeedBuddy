import { z } from "zod";

import { ConflictError, NotFoundError } from "../errors";
import { type PlacedPhoto, placedPhotoSchema } from "./photos";
import { unitCodeSchema, unitIdSchema } from "./schema";

export class ExperimentNotFoundError extends NotFoundError {
  readonly code = "experiment_not_found";
}
export class ExperimentObservationImageNotFoundError extends NotFoundError {
  readonly code = "experiment_observation_image_not_found";
}
export class ObservationNotFoundError extends NotFoundError {
  readonly code = "observation_not_found";
}
export class TreatmentNotFoundError extends NotFoundError {
  readonly code = "treatment_not_found";
}
export class UnitNotFoundError extends NotFoundError {
  readonly code = "unit_not_found";
}
export class CultureEventNotFoundError extends NotFoundError {
  readonly code = "culture_event_not_found";
}

export class ResultReleaseNotFoundError extends NotFoundError {
  readonly code = "result_release_not_found";
}

export class ExperimentNameTakenError extends ConflictError {
  readonly code = "experiment_name_taken";
}
export class ExperimentRecordsConflictError extends ConflictError {
  readonly code = "experiment_records_conflict";
}
/** A release is kept for good, and the experiment with it. */
export class ExperimentReleasedError extends ConflictError {
  readonly code = "experiment_released";
}
/** Nothing was recorded yet, so there is no result to release. */
export class ReleaseWithoutRecordsError extends ConflictError {
  readonly code = "release_without_records";
}
export class ImageStorageConflictError extends ConflictError {
  readonly code = "image_storage_conflict";
}
export class ObservationConflictError extends ConflictError {
  readonly code = "observation_conflict";
}
export class ExperimentArchivedError extends ConflictError {
  readonly code = "experiment_archived";
}
/** The setting has no effect under the way the experiment takes its denominator. */
export class ExperimentMeasurementConflictError extends ConflictError {
  readonly code = "experiment_measurement_conflict";
}
export class ExperimentRetiredPinError extends ConflictError {
  readonly code = "experiment_retired_pin";
}
export class ExperimentModelConflictError extends ConflictError {
  readonly code = "experiment_model_conflict";
}

export class TreatmentNameTakenError extends ConflictError {
  readonly code = "treatment_name_taken";
}
export class TreatmentConflictError extends ConflictError {
  readonly code = "treatment_conflict";
}
export class UnitConflictError extends ConflictError {
  readonly code = "unit_conflict";
}
// Treatment selection count changed between request and execution.
export class UnitSelectionConflictError extends ConflictError {
  readonly code = "unit_selection_conflict";
}
export class ObservationImageConflictError extends ConflictError {
  readonly code = "observation_image_conflict";
}

/** The units whose manual count changed after the caller last saw it. */
export const overtakenReadingsDetailsSchema = z.strictObject({
  overtaken: z
    .array(z.strictObject({ id: unitIdSchema, code: unitCodeSchema }))
    .min(1),
});

export class ManualReadingConflictError extends ConflictError {
  readonly code = "manual_reading_conflict";
  override get details() {
    return this.overtaken.length
      ? overtakenReadingsDetailsSchema.parse({ overtaken: this.overtaken })
      : {};
  }
  constructor(
    message: string,
    private readonly overtaken: readonly { id: string; code: string }[] = [],
  ) {
    super(message);
  }
}

export const imageAlreadyUsedDetailsSchema = z.strictObject({
  images: z.array(placedPhotoSchema).min(1),
});

export class ExperimentObservationImageConflictError extends ConflictError {
  readonly code = "experiment_observation_image_conflict";
  override get details() {
    return imageAlreadyUsedDetailsSchema.parse({ images: this.images });
  }
  constructor(public readonly images: PlacedPhoto[]) {
    const first = images[0]!;
    super(
      `${first.filename} already represents unit ${first.unit} on ${first.observedOn}`,
    );
  }
}

export class UnitNameTakenError extends ConflictError {
  readonly code = "unit_name_taken";
}
