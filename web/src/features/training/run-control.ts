import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";

import { isAdmin } from "../../domain/auth/schema";
import { identifierLabel } from "../../domain/identifiers/schema";
import type { ManagedTrainingDetail } from "../../domain/training/read-model";
import type { TrainingControl } from "../../domain/training/schema";
import { isTrainingRunActive } from "../../domain/training/schema";
import {
  getTrainingRunStamp,
  updateTrainingRun,
} from "../../functions/training";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";

const workbench = getRouteApi("/_workbench");

/** Also watches a blocked run, so it can resume once the blocking run ends. */
export function useTrainingRunProgress({
  run,
  stamp,
  blockedByRunId,
}: ManagedTrainingDetail): void {
  useRefreshOnChange(
    () => getTrainingRunStamp({ data: { model: run.modelId, runId: run.id } }),
    stamp,
    10_000,
    isTrainingRunActive(run) || blockedByRunId !== null,
  );
}

export function useTrainingRunControl(
  detail: Pick<ManagedTrainingDetail, "run" | "senderId">,
) {
  const confirmDestructive = useConfirmDestructive();
  const { run, senderId } = detail;
  const { user } = workbench.useLoaderData();
  const action = useAsyncAction();
  const [resuming, setResuming] = useState(false);
  const send = (control: TrainingControl) => controlRun(detail, control);
  return {
    canStop: senderId === null || senderId === user.id || isAdmin(user),
    busy: action.busy,
    pause: () => {
      void action.run(() => send({ action: "pause" }), m.training_not_paused());
    },
    resume: () => setResuming(true),
    cancel: () => {
      confirmDestructive({
        title: m.training_cancel_title({ run: identifierLabel(run.id) }),
        content: m.training_cancel_note(),
        confirmLabel: m.training_cancel_confirm(),
        failure: m.training_not_cancelled(),
        onConfirm: async () => {
          await send({ action: "cancel" });
        },
      });
    },
    resuming,
    closeResume: () => setResuming(false),
  };
}

export type TrainingRunControl = ReturnType<typeof useTrainingRunControl>;

// Sends `run.attempt` for optimistic concurrency; stale control actions are rejected server-side.
export function controlRun(
  { run }: Pick<ManagedTrainingDetail, "run">,
  control: TrainingControl,
) {
  return updateTrainingRun({
    data: { model: run.modelId, runId: run.id, attempt: run.attempt, control },
  });
}
