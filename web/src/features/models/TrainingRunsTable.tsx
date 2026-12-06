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
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { Timestamp } from "../../ui/Timestamp";
import { ResumeTrainingDialog } from "../training/ResumeTrainingDialog";
import { useTrainingRunControl } from "../training/run-control";
import { TrainingRunMenu } from "../training/TrainingRunMenu";
import { TrainingRunState } from "../training/TrainingRunState";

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
          <TableHead>{m.status_label()}</TableHead>
          <TableHead>{m.corpus_training_scope()}</TableHead>
          <TableHead numeric>{m.parameter_epochs()}</TableHead>
          <TableHead>{m.training_outputs()}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {runs.map((entry) => {
          const scopeText =
            entry.kind === "managed"
              ? entry.scopeLabel || m.corpus_all()
              : entry.run.externalCorpus.description;
          return (
            <TableRow key={entry.run.id} clickable>
              <TableCell cellSlot="title" className="whitespace-nowrap">
                <Flexbox horizontal align="center" gap={8}>
                  <TextLink
                    className="whitespace-nowrap"
                    render={
                      <Link
                        to="/models/$model/runs/$runId"
                        params={{
                          model: entry.run.modelId,
                          runId: entry.run.id,
                        }}
                      />
                    }
                  >
                    <Timestamp value={entry.run.createdAt} />
                  </TextLink>
                  <Text
                    as="span"
                    size="xs"
                    type="tertiary"
                    className="whitespace-nowrap"
                  >
                    <IdentifierName id={entry.run.id} />
                  </Text>
                </Flexbox>
              </TableCell>
              <TableCell
                cellLabel={m.status_label()}
                className="whitespace-nowrap"
              >
                {entry.kind === "managed" ? (
                  <TrainingRunState run={entry.run} />
                ) : (
                  <Status tone="success">{m.batch_state_done()}</Status>
                )}
              </TableCell>
              <TableCell cellLabel={m.corpus_training_scope()}>
                <OverflowTooltip title={scopeText}>
                  <Text as="span" ellipsis className="block max-w-56">
                    {scopeText}
                  </Text>
                </OverflowTooltip>
              </TableCell>
              <TableCell
                cellLabel={m.parameter_epochs()}
                numeric
                className="whitespace-nowrap"
              >
                {m.progress_count({
                  completed: entry.completed,
                  total: entry.run.recipe.parameters.epochs,
                })}
              </TableCell>
              <TableCell
                cellLabel={m.training_outputs()}
                className="whitespace-nowrap"
              >
                <Flexbox horizontal align="center" gap={8} wrap="wrap">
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
              <TableCell cellSlot="actions" className="text-end">
                {entry.kind === "managed" ? (
                  <RunControl
                    senderId={entry.senderId}
                    run={entry.run}
                    training={training}
                  />
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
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
      <TrainingRunMenu
        run={run}
        control={control}
        blocked={!!blockedByRunId}
        trigger="row"
      />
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
