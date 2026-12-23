import type { SampleOverview, TrainingReadiness } from "../corpus/read-model";
import type { ModelTag } from "../corpus/schema";
import type { VersionPreview } from "../experiments/version-preview";
import type { TrainingRunOverview } from "../training/read-model";
import type { Tally } from "./classes";
import type { ModelRecords } from "./contracts";
import type { Model, ModelVersion } from "./schema";

export interface ModelOverview {
  confirmed: number;
  validation: number;
  activeTraining: "queued" | "running" | null;
  model: Model;
  records: ModelRecords;
  currentVersionId: string | null;
  pendingAiImages: number;
}
export const MODEL_TABS = [
  "versions",
  "samples",
  "review",
  "experiments",
] as const;
export type ModelTab = (typeof MODEL_TABS)[number];

interface ModelHeader {
  /** Changes when what the page waits for changes; null when nothing can. */
  stamp: string | null;
  model: Model;
  records: ModelRecords;
  aiReview: { pendingImages: number };
}
export type ModelDetail<Review = unknown> = ModelHeader &
  (
    | ({ tab: "review" } & Review)
    | {
        tab: "versions";
        medianFrameLongEdge: number | null;
        versions: VersionOverview[];
        tags: ModelTag[];
        training: TrainingReadiness;
        runs: TrainingRunOverview[];
        confirmed: number;
        confirmedTrain: number;
        validation: number;
        activeExperimentsCount: number;
      }
    | {
        tab: "samples";
        samples: SampleOverview[];
        tags: ModelTag[];
        experiments: { id: string; name: string }[];
        reviewedSinceLastRun: number;
        /** Experiments whose confirmed photographs join the samples by themselves. */
        syncingExperiments: number;
        confirmed: number;
        confirmedTrain: number;
        validation: number;
        currentVersionId: string | null;
      }
    | {
        tab: "experiments";
        experiments: {
          id: string;
          name: string;
          pinnedVersionId: string | null;
          effectiveVersionId: string | null;
          archivedAt: string | null;
          units: number;
          observations: number;
        }[];
      }
  );

export interface VersionOverview {
  version: ModelVersion;
  trainingRunId: string | null;
  current: boolean;
  /** Null for the current version or versions without held-out validation images. */
  comparison: VersionComparison | null;
}

export type ComparedReading = Tally | "failed" | null;

export interface ComparedImage {
  digest: string;
  filename: string;
  reviewed: Tally;
  candidate: ComparedReading;
  /** Always null when the model has no current version. */
  current: ComparedReading;
}

export interface CountAccuracy {
  /** Per-class mean absolute count error per image. */
  meanError: Record<string, number>;
}

interface ReadProgress {
  read: number;
  failed: number;
}

/** Validation comparison against the current version; `accuracy` is computed only over images both versions read. */
export interface VersionComparison {
  currentVersionId: string | null;
  heldOut: number;
  candidate: ReadProgress;
  current: ReadProgress | null;
  scored: number;
  accuracy: {
    candidate: CountAccuracy;
    current: CountAccuracy | null;
  } | null;
}

export interface VersionComparisonImages extends VersionComparison {
  images: ComparedImage[];
}

export interface VersionComparisonDetail extends VersionComparisonImages {
  unknownTrainingOverlap: boolean;
  /** Held-out images showing a dish that either version trained on in another photograph. */
  sharedUnitLeakageCount: number;
  impact: VersionImpact;
}

export interface VersionImpact {
  followingExperiments: FollowingExperiment[];
  /** Archived ones and those that keep to a version of their own. */
  unaffectedExperimentsCount: number;
}

export interface FollowingExperiment {
  id: string;
  name: string;
  /** Photographs whose reading comes from the default version. */
  unconfirmedPhotos: number;
  /** Those the candidate has read. It reads the others only once it is the default. */
  readPhotos: number;
  /** Null when the candidate has read none of them. */
  preview: VersionPreview | null;
}
