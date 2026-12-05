import { Link } from "@tanstack/react-router";
import { Network } from "lucide-react";

import type { TrainingReadiness } from "../../domain/corpus/read-model";
import type { VersionOverview } from "../../domain/models/read-model";
import type { TrainingRunOverview } from "../../domain/training/read-model";
import type { TrainingRun } from "../../domain/training/schema";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { IdentifierName } from "../../ui/IdentifierName";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Status } from "../../ui/kit/Status";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { TextLink } from "../../ui/kit/TextLink";
import { Timestamp } from "../../ui/Timestamp";
import { ResumeTrainingDialog } from "../training/ResumeTrainingDialog";
import { useTrainingRunControl } from "../training/run-control";
import { TrainingRunMenu } from "../training/TrainingRunMenu";

export function TrainingRunsTable({
  runs,
  versions,
  training,
}: {
  runs: TrainingRunOverview[];
  versions: VersionOverview[];
  training: TrainingReadiness;
}) {
  useRouteRefresh(10_000, training.active !== null);
  const outputs = new Map<string, VersionOverview[]>();
  for (const row of versions) {
    const { trainingRunId } = row;
    if (!trainingRunId) continue;
    const ids = outputs.get(trainingRunId) ?? [];
    ids.push(row);
    outputs.set(trainingRunId, ids);
  }
  return (
    <Table
      aria-label={m.training_runs_title()}
      narrow="cards"
      empty={
        runs.length === 0 ? (
          <Empty icon={Network} title={m.training_runs_empty()} />
        ) : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableHead>{m.run_column_run()}</TableHead>
          <TableHead>{m.exp_sort_created()}</TableHead>
          <TableHead>{m.training_sender()}</TableHead>
          <TableHead>{m.training_run_kind()}</TableHead>
          <TableHead>{m.status_label()}</TableHead>
          <TableHead>{m.corpus_training_scope()}</TableHead>
          <TableHead numeric>{m.parameter_epochs()}</TableHead>
          <TableHead>{m.training_outputs()}</TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {runs.map((entry) => (
          <TableRow key={entry.run.id}>
            <TableCell cellSlot="title">
              <IdentifierName
                id={entry.run.id}
                render={
                  <TextLink
                    render={
                      <Link
                        to="/models/$model/runs/$runId"
                        params={{
                          model: entry.run.modelId,
                          runId: entry.run.id,
                        }}
                      />
                    }
                  />
                }
              />
            </TableCell>
            <TableCell cellLabel={m.exp_sort_created()}>
              <Timestamp value={entry.run.createdAt} />
            </TableCell>
            <TableCell cellLabel={m.training_sender()}>
              {entry.kind === "managed" ? (
                (entry.senderName ?? m.deleted_user())
              ) : (
                <Absent />
              )}
            </TableCell>
            <TableCell cellLabel={m.training_run_kind()}>
              {entry.kind === "managed"
                ? m.training_managed()
                : m.training_offline()}
            </TableCell>
            <TableCell cellLabel={m.status_label()}>
              {entry.kind === "managed" ? (
                <RunControl
                  senderId={entry.senderId}
                  run={entry.run}
                  training={training}
                />
              ) : (
                <Status tone="success">{m.batch_state_done()}</Status>
              )}
            </TableCell>
            <TableCell cellLabel={m.corpus_training_scope()}>
              {entry.kind === "managed"
                ? entry.scopeLabel || m.corpus_all()
                : entry.run.externalCorpus.description}
              {Array.from(
                new Set(
                  entry.snapshotArea
                    ? [entry.snapshotArea]
                    : (outputs.get(entry.run.id) ?? []).flatMap(
                        (row) => row.version.artifact?.inference.area ?? [],
                      ),
                ),
              ).map((area) => (
                <div key={area}>
                  {area === "dish"
                    ? m.version_area_dish()
                    : m.version_area_image()}
                </div>
              ))}
            </TableCell>
            <TableCell cellLabel={m.parameter_epochs()} numeric>
              {m.progress_count({
                completed: entry.completed,
                total: entry.run.recipe.parameters.epochs,
              })}
            </TableCell>
            <TableCell cellLabel={m.training_outputs()}>
              <Flexbox gap={4}>
                {outputs.get(entry.run.id)?.map(({ version, current }) =>
                  !current && version.artifact && !version.retiredAt ? (
                    <IdentifierName
                      key={version.id}
                      id={version.id}
                      render={
                        <TextLink
                          render={
                            <Link
                              to="/models/$model"
                              params={{ model: version.modelId }}
                              search={{
                                tab: "versions",
                                version: version.id,
                              }}
                            />
                          }
                        />
                      }
                    />
                  ) : (
                    <IdentifierName key={version.id} id={version.id} />
                  ),
                ) ?? <Absent />}
              </Flexbox>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
function RunControl({
  senderId,
  run,
  training,
}: {
  senderId: string | null;
  run: TrainingRun;
  training: TrainingReadiness;
}) {
  const blockedByRunId =
    training.active && training.active.id !== run.id
      ? training.active.id
      : null;
  const control = useTrainingRunControl(
    { run, senderId, blockedByRunId },
    { poll: false },
  );
  return (
    <>
      <TrainingRunMenu run={run} control={control} blocked={!!blockedByRunId} />
      {control.resuming && (
        <ResumeTrainingDialog
          detail={{ run, workers: training.workers }}
          open
          onClose={control.closeResume}
        />
      )}
    </>
  );
}
