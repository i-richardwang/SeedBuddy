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
/** Seconds since each worker was last seen, by worker ID. They grow on their own, so no stamp covers them. */
export type WorkerAges = Record<string, number | null>;

export interface WorkerPresenceDetail {
  /** Changes with anything shown here except the ages. */
  stamp: string;
  workers: WorkerOverview[];
}

export interface TrainingWorkerOverview {
  workerId: string;
  online: boolean;
  personal: boolean;
  hardware: WorkerHardware | null;
}
