import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { identifierLabel } from "../../domain/identifiers/schema";
import type { ManagedTrainingDetail } from "../../domain/training/read-model";
import {
  TRAINING_STALL_MINUTES,
  type TrainingRunStall,
} from "../../domain/training/stall";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { Timestamp } from "../../ui/Timestamp";
import type { TrainingRunControl } from "./run-control";
import { TrainingAttemptState } from "./TrainingRunState";

export function TrainingRunAlerts({
  detail: { run, stall, blockedByRunId },
  control,
}: {
  detail: ManagedTrainingDetail;
  control: TrainingRunControl;
}) {
  const hasFailed = run.state.status === "failed";
  const hasStall = run.state.status === "running" && stall !== null;
  if (!hasFailed && !blockedByRunId && !hasStall) return null;
  return (
    <Flexbox gap={12}>
      {run.state.status === "failed" ? (
        <Alert
          type="error"
          title={m.training_failed_title()}
          detail={run.state.error}
        />
      ) : null}
      {blockedByRunId ? (
        <Alert
          type="warning"
          title={m.training_blocked_title({
            run: identifierLabel(blockedByRunId),
          })}
          description={m.training_blocked_description()}
          action={
            <Button
              size="small"
              render={
                <Link
                  to="/models/$model/runs/$runId"
                  params={{
                    model: run.modelId,
                    runId: blockedByRunId,
                  }}
                />
              }
            >
              {m.training_blocked_view()}
            </Button>
          }
        />
      ) : null}
      {run.state.status === "running" && stall ? (
        <StallAlert
          stall={stall}
          worker={run.state.workerId}
          control={control}
        />
      ) : null}
    </Flexbox>
  );
}

export function TrainingAttempts({
  detail: { run, stall, attempts },
  empty,
}: {
  empty: ReactNode;
  detail: ManagedTrainingDetail;
  control?: TrainingRunControl;
}) {
  return (
    <Table
      aria-label={m.training_attempts()}
      size="small"
      narrow="cards"
      empty={attempts.length === 0 ? empty : undefined}
    >
      <TableHeader>
        <tr>
          <TableHead className="w-20">{m.attempt_column_number()}</TableHead>
          <TableHead>{m.worker_label()}</TableHead>
          <TableHead>{m.attempt_column_started()}</TableHead>
          <TableHead>{m.status_label()}</TableHead>
          <TableHead>{m.attempt_column_reason()}</TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {attempts.map((attempt) => (
          <TableRow key={attempt.attempt}>
            <TableCell cellSlot="title" className="whitespace-nowrap">
              {m.attempt_number({ attempt: attempt.attempt })}
            </TableCell>
            <TableCell
              cellLabel={m.worker_label()}
              className="whitespace-nowrap"
            >
              {attempt.workerId ?? <Absent />}
            </TableCell>
            <TableCell
              cellLabel={m.attempt_column_started()}
              className="whitespace-nowrap"
            >
              {attempt.startedAt ? (
                <Timestamp value={attempt.startedAt} />
              ) : (
                <Absent />
              )}
            </TableCell>
            <TableCell
              cellLabel={m.status_label()}
              className="whitespace-nowrap"
            >
              <TrainingAttemptState
                outcome={
                  attempt.outcome === null &&
                  attempt.attempt === run.attempt &&
                  stall === "worker-lost"
                    ? "expired"
                    : attempt.outcome
                }
              />
            </TableCell>
            <TableCell cellLabel={m.attempt_column_reason()}>
              {attempt.error ? (
                <OverflowTooltip title={attempt.error}>
                  <Text ellipsis className="max-w-md">
                    {attempt.error}
                  </Text>
                </OverflowTooltip>
              ) : (
                <Absent />
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function StallAlert({
  stall,
  worker,
  control,
}: {
  stall: TrainingRunStall;
  worker: string;
  control: TrainingRunControl;
}) {
  return (
    <Alert
      type="warning"
      title={
        stall === "worker-lost"
          ? m.training_worker_lost({ worker })
          : m.training_stall_no_progress({ minutes: TRAINING_STALL_MINUTES })
      }
      description={
        stall === "worker-lost"
          ? m.training_stall_reconnect()
          : m.training_stall_move()
      }
      action={
        <Button
          size="small"
          disabled={!control.canStop}
          loading={control.busy}
          onClick={control.pause}
        >
          {m.training_pause()}
        </Button>
      }
    />
  );
}
