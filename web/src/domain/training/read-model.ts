import type { ModelArea } from "../models/area";
import type { Model } from "../models/schema";
import type { TrainingWorkerOverview } from "../workers/read-model";
import type { ObservedEpoch, OfflineRun } from "./history";
import type { TrainingPresetId } from "./recipes";
import type { TrainingAttempt, TrainingRun } from "./schema";
import type { TrainingRunStall } from "./stall";

interface ManagedRecord {
  kind: "managed";
  scopeLabel: string;
  presetId: TrainingPresetId | null;
  run: TrainingRun;
}
interface OfflineRecord {
  kind: "offline";
  run: OfflineRun;
}
export type TrainingRecord = ManagedRecord | OfflineRecord;

export type TrainingRunOverview = TrainingRecord & {
  senderId: string | null;
  senderName: string | null;
  completed: number;
  snapshotArea: ModelArea | null;
};

interface RecordDetail {
  snapshotArea: ModelArea | null;
  model: Model;
  currentVersionId: string | null;
  epochs: ObservedEpoch[];
  outputs: {
    id: string;
    area: ModelArea | null;
    selectedEpoch: number | null;
  }[];
}

export type TrainingRecordDetail =
  ManagedTrainingDetail | (RecordDetail & OfflineRecord);

export interface ManagedTrainingDetail extends RecordDetail, ManagedRecord {
  /** Changes when what the page waits for changes. */
  stamp: string;
  senderId: string | null;
  senderName: string | null;
  stall: TrainingRunStall | null;
  /** Active run for the same model blocking this paused/failed run from resuming. */
  blockedByRunId: string | null;
  /** Ordered newest first. */
  attempts: TrainingAttempt[];
  workers: TrainingWorkerOverview[];
}
