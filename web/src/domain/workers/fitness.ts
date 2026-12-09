import type { TrainingParameters } from "../training/parameters";
import type { TrainingWorkerOverview } from "./read-model";
import type { WorkerHardware } from "./schema";

const GIB = 1024 ** 3;
const LOW_MEMORY_TILE_SIZE = 640;
const MIN_LARGE_TILE_MEMORY = { cuda: 10 * GIB, mps: 14 * GIB };

type TrainingGeometry = Pick<TrainingParameters, "imgsz" | "tile">;
type TrainingWarning = "cpu_only" | "low_cuda_memory" | "low_mps_memory";

export function hardwareLabel({
  deviceName,
  memoryBytes,
}: WorkerHardware): string {
  if (memoryBytes === null) return deviceName;
  const gib = memoryBytes / GIB;
  return `${deviceName} (${Number(gib.toFixed(gib < 10 ? 1 : 0))} GiB)`;
}

function hardwareWarning(
  hardware: WorkerHardware | null,
  { imgsz, tile = imgsz }: TrainingGeometry,
): TrainingWarning | null {
  if (!hardware) return null;
  const { accelerator, memoryBytes } = hardware;
  if (accelerator === "cpu") return "cpu_only";
  if (
    memoryBytes === null ||
    Math.min(imgsz, tile) <= LOW_MEMORY_TILE_SIZE ||
    memoryBytes >= MIN_LARGE_TILE_MEMORY[accelerator]
  )
    return null;
  return accelerator === "cuda" ? "low_cuda_memory" : "low_mps_memory";
}

/** Any eligible shared worker can claim an automatic assignment. */
export function trainingWorkerWarning(
  workers: readonly TrainingWorkerOverview[],
  targetWorkerId: string | null,
  geometry: TrainingGeometry,
): TrainingWarning | null {
  if (targetWorkerId !== null) {
    const worker = workers.find((worker) => worker.workerId === targetWorkerId);
    return hardwareWarning(worker?.hardware ?? null, geometry);
  }
  const shared = workers.filter((worker) => worker.online && !worker.personal);
  const reasons = new Set(
    shared.map((worker) => hardwareWarning(worker.hardware, geometry)),
  );
  return reasons.size === 1 ? [...reasons][0]! : null;
}

const ACCELERATOR_RANK = { cuda: 3, mps: 2, cpu: 1, unknown: 0 } as const;

function compareWorkers(
  a: TrainingWorkerOverview,
  b: TrainingWorkerOverview,
): number {
  const aRank = ACCELERATOR_RANK[a.hardware?.accelerator ?? "unknown"];
  const bRank = ACCELERATOR_RANK[b.hardware?.accelerator ?? "unknown"];
  return (
    Number(bRank > ACCELERATOR_RANK.cpu) -
      Number(aRank > ACCELERATOR_RANK.cpu) ||
    Number(a.personal) - Number(b.personal) ||
    bRank - aRank ||
    (b.hardware?.memoryBytes ?? 0) - (a.hardware?.memoryBytes ?? 0) ||
    a.workerId.localeCompare(b.workerId)
  );
}

export function selectPreferredTrainingWorker(
  workers: readonly TrainingWorkerOverview[],
): string | null {
  const best = workers
    .filter((worker) => worker.online)
    .sort(compareWorkers)[0];
  return best?.personal ? best.workerId : null;
}
