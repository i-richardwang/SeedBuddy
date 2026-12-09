import { useState } from "react";

import { identifierLabel } from "../../domain/identifiers/schema";
import type { ManagedTrainingDetail } from "../../domain/training/read-model";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { controlRun } from "./run-control";
import {
  TrainingHardwareWarning,
  TrainingWorkerSelect,
  trainingWorkerHint,
} from "./TrainingWorkerSelect";

type ResumeDetail = Pick<ManagedTrainingDetail, "run" | "workers">;

const FORM_ID = "resume-training";

export function ResumeTrainingDialog({
  detail,
  open,
  onClose,
}: {
  detail: ResumeDetail;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={open}>
      {(afterClose) => (
        <ResumeTrainingSession
          detail={detail}
          open={open}
          onClose={onClose}
          afterClose={afterClose}
        />
      )}
    </DialogSession>
  );
}

function ResumeTrainingSession({
  detail,
  open,
  onClose,
  afterClose,
}: {
  detail: ResumeDetail;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const { run, workers } = detail;
  const saved = run.checkpoint;
  const offered = (workerId: string | null) =>
    workers.some((worker) => worker.workerId === workerId);
  const checkpointAvailable = saved !== null && offered(saved.workerId);
  const [from, setFrom] = useState<"saved" | "start">(
    checkpointAvailable ? "saved" : "start",
  );
  const [targetWorkerId, setTargetWorkerId] = useState<string | null>(
    offered(run.targetWorkerId) ? run.targetWorkerId : null,
  );

  // Reconcile draft against live worker availability if the checkpoint or target worker drops while open.
  const effectiveFrom = checkpointAvailable ? from : "start";
  const effectiveTarget = offered(targetWorkerId) ? targetWorkerId : null;
  const workerId =
    effectiveFrom === "saved" && saved ? saved.workerId : effectiveTarget;
  const retry = run.state.status === "failed";
  const label = identifierLabel(run.id);
  const okText =
    retry || (saved && effectiveFrom === "start")
      ? m.retry_action()
      : m.training_resume();

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        retry
          ? m.training_retry_title({ run: label })
          : m.training_resume_title({ run: label })
      }
      okText={okText}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(
            () =>
              controlRun(detail, {
                action: "resume",
                targetWorkerId: workerId,
                restart: effectiveFrom === "start",
              }),
            retry ? m.training_not_retried() : m.training_not_continued(),
            {
              onSuccess: () => {
                toast.success(m.training_queued());
                onClose();
              },
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        {saved ? (
          <Form.Field label={m.training_resume_from()} fieldset>
            <ToggleGroup
              aria-label={m.training_resume_from()}
              value={effectiveFrom}
              onChange={(next) => {
                action.clearError();
                setFrom(next);
              }}
              options={[
                {
                  value: "saved",
                  label: m.training_resume_from_saved({ epoch: saved.epoch }),
                  disabled: action.busy || !checkpointAvailable,
                },
                {
                  value: "start",
                  label: m.training_resume_from_start(),
                  disabled: action.busy,
                },
              ]}
            />
          </Form.Field>
        ) : (
          <Text size="xs" type="secondary">
            {m.training_resume_no_progress()}
          </Text>
        )}
        {effectiveFrom === "saved" && saved ? (
          <Text size="xs" type="secondary">
            {m.training_worker_resume_local({ worker: saved.workerId })}
          </Text>
        ) : (
          <>
            {saved && !checkpointAvailable ? (
              <Text size="xs" type="secondary">
                {m.training_worker_resume_unavailable({
                  worker: saved.workerId,
                })}
              </Text>
            ) : null}
            <Form.Field
              label={m.worker_label()}
              desc={trainingWorkerHint(workers, workerId)}
            >
              <TrainingWorkerSelect
                workers={workers}
                value={workerId}
                onChange={(next) => {
                  action.clearError();
                  setTargetWorkerId(next);
                }}
                disabled={action.busy}
              />
            </Form.Field>
            {workerId === null &&
            !workers.some((w) => w.online && !w.personal) ? (
              <Alert type="info" title={m.training_worker_unavailable()} />
            ) : null}
          </>
        )}
        <TrainingHardwareWarning
          workers={workers}
          targetWorkerId={workerId}
          parameters={run.recipe.parameters}
        />
      </Form>
    </FormDialog>
  );
}
