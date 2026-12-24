import type { DishState } from "../images/coverage";
import type { ImageSplit, TrainingRun } from "../training/schema";
import type { TrainingWorkerOverview } from "../workers/read-model";
export interface TrainingReadiness {
  // Active training run for this model.
  active: TrainingRun | null;
  workers: TrainingWorkerOverview[];
}

export type SampleState = "reviewed" | "draft" | "detected" | "unread";

export interface SampleOverview {
  digest: string;
  split: ImageSplit;
  /** The model has trained on this dish, so it stays in training. */
  splitLocked: boolean;
  /** Samples of the same culture dish, this one included. They change sides together. */
  dishSamples: number;
  tags: string[];
  dishStatus: DishState["status"];
  filename: string;
  detectionCount: number | null;
  state: SampleState;
  inferenceStatus: "failed" | "queued" | "running" | "succeeded" | null;
  pendingAiCount: number;
  hasPendingScan: boolean;
  hasPendingAi: boolean;
  pendingAiInitial: boolean;
  reviewCount: number | null;
  draftCount: number | null;
  // Unclear images are still included in training.
  unclear: boolean;
}
