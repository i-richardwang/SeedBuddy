import type { ModelArtifact } from "../../domain/models/schema";

export const INFERENCE_MAX_ATTEMPTS = 3;
export const INFERENCE_WORKER_COOLDOWN_SECONDS = 60;
/** How long an idle claim relies on the last demand scan when this process changed nothing. */
export const INFERENCE_DEMAND_MAX_AGE_SECONDS = 30;

/** Fixed per-attempt timeout budget (scales with input size; heartbeats never extend it). */
export function inferenceBudgetSeconds(artifact: ModelArtifact): number {
  return Math.min(
    1800,
    600 + 120 * Math.ceil((artifact.inference.imageSize / 1024) ** 2),
  );
}

export function retryDelaySeconds(attempts: number): number {
  return Math.min(60, 5 * 2 ** Math.max(0, attempts - 1));
}
