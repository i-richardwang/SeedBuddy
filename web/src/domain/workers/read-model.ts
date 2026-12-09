import type { WorkerPresence } from "./presence";
import type { WorkerActivity, WorkerHardware } from "./schema";

export interface WorkerOverview {
  workerId: string;
  /** Owner account name, or null for a shared worker. */
  ownerName: string | null;
  removable: boolean;
  presence: WorkerPresence;
  lastSeenSeconds: number | null;
  activity: WorkerActivity | null;
  hardware: WorkerHardware | null;
}
export interface WorkerPresenceDetail {
  workers: WorkerOverview[];
}

export interface TrainingWorkerOverview {
  workerId: string;
  online: boolean;
  personal: boolean;
  hardware: WorkerHardware | null;
}
