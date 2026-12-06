import type { ModelVersion } from "../../domain/models/schema";
import { m } from "../../paraglide/messages";
import type { Movement } from "./comparison";

const VERSION_SOURCE_LABELS = {
  retired: m.version_source_retired,
  import: m.version_source_import,
  training_run: m.version_source_training,
} as const satisfies Record<ModelVersion["source"]["kind"], () => string>;

export function versionSourceLabel(source: ModelVersion["source"]): string {
  return VERSION_SOURCE_LABELS[source.kind]();
}

export function movementTone(moved: Movement): "success" | "error" | undefined {
  if (moved === "none") return undefined;
  return moved === "better" ? "success" : "error";
}
