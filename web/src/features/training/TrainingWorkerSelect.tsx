import type { TrainingParameters } from "../../domain/training/parameters";
import {
  hardwareLabel,
  trainingWorkerWarning,
} from "../../domain/workers/fitness";
import type { TrainingWorkerOverview } from "../../domain/workers/read-model";
import { m } from "../../paraglide/messages";
import { Alert } from "../../ui/kit/Alert";
import { Select } from "../../ui/kit/Select";

export function trainingWorkerHint(
  workers: TrainingWorkerOverview[],
  workerId: string | null,
): string | undefined {
  return workers.find((worker) => worker.workerId === workerId)?.personal
    ? m.training_worker_personal_hint()
    : undefined;
}

function workerLabel({
  workerId: worker,
  online,
  personal,
}: TrainingWorkerOverview): string {
  if (personal)
    return online
      ? m.training_worker_personal({ worker })
      : m.training_worker_personal_offline({ worker });
  return online ? worker : m.training_worker_offline({ worker });
}

export function TrainingWorkerSelect({
  workers,
  value,
  onChange,
  disabled,
}: {
  workers: TrainingWorkerOverview[];
  value: string | null;
  onChange: (workerId: string | null) => void;
  disabled: boolean;
}) {
  return (
    <Select
      value={value ?? ""}
      disabled={disabled}
      onChange={(id) => onChange(id || null)}
      options={[
        { value: "", label: m.training_worker_auto() },
        ...workers.map((worker) => ({
          value: worker.workerId,
          label: worker.hardware
            ? `${workerLabel(worker)} · ${hardwareLabel(worker.hardware)}`
            : workerLabel(worker),
        })),
      ]}
    />
  );
}

export function TrainingHardwareWarning({
  workers,
  targetWorkerId,
  parameters,
}: {
  workers: TrainingWorkerOverview[];
  targetWorkerId: string | null;
  parameters: TrainingParameters;
}) {
  const reason = trainingWorkerWarning(workers, targetWorkerId, parameters);
  if (!reason) return null;
  const messages = {
    cpu_only: m.training_guard_cpu,
    low_cuda_memory: m.training_guard_cuda,
    low_mps_memory: m.training_guard_mps,
  };
  return <Alert type="warning" title={messages[reason]()} />;
}
