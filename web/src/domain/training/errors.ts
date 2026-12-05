import {
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
} from "../errors";

export class TrainingRunConflictError extends ConflictError {
  readonly code = "training_run_conflict";
}
export class TrainingRunNotFoundError extends NotFoundError {
  readonly code = "training_run_not_found";
}
export class TrainingArtifactInvalidError extends ValidationError {
  readonly code = "training_artifact_invalid";
}

export class TrainingControlForbiddenError extends DomainError {
  readonly category = "forbidden" as const;
  readonly code = "training_control_forbidden";
}
