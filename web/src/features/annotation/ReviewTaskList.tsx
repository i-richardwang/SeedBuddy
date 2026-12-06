import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";

import {
  type BatchState,
  batchState,
  sortBatches,
} from "../../domain/annotation/changesets";
import { m } from "../../paraglide/messages";
import { Flexbox } from "../../ui/kit/Flex";
import { Status, type StatusTone } from "../../ui/kit/Status";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { formatCount } from "../../ui/numbers";
import { Timestamp } from "../../ui/Timestamp";
import {
  type ReviewTaskSummary,
  reviewTaskKindLabel,
  reviewTaskTitle,
} from "./review-queue";

const STATES = {
  pending: { tone: "warning", label: m.batch_state_pending },
  partial: { tone: "info", label: m.batch_state_partial },
  done: { tone: "success", label: m.batch_state_done },
} as const satisfies Record<
  BatchState,
  { tone: StatusTone; label: () => string }
>;

export function ReviewTaskList({
  modelId,
  tasks,
  selectedTask,
  detail,
  empty,
}: {
  modelId: string;
  tasks: readonly ReviewTaskSummary[];
  selectedTask?: string;
  detail: ReactNode;
  empty: ReactNode;
}) {
  return (
    <Table
      aria-label={m.ai_suggestions_label()}
      narrow="cards"
      empty={tasks.length === 0 ? empty : undefined}
    >
      <TableHeader>
        <tr>
          <TableHead>{m.batch_column_batch()}</TableHead>
          <TableHead>{m.batch_column_progress()}</TableHead>
          <TableHead numeric>{m.corpus_images()}</TableHead>
          <TableHead>{m.batch_column_created()}</TableHead>
          <TableHead>{m.status_label()}</TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {sortBatches(tasks).map((task) => {
          const state = STATES[batchState(task)];
          return (
            <Fragment key={task.id}>
              <TableRow clickable>
                <TableCell cellSlot="title">
                  <Flexbox horizontal align="center" gap={8} wrap="wrap">
                    <TextLink
                      className="block max-w-80 truncate"
                      render={
                        <Link
                          to="/models/$model"
                          params={{ model: modelId }}
                          aria-expanded={selectedTask === task.id}
                          search={{
                            tab: "review",
                            task:
                              selectedTask === task.id ? undefined : task.id,
                          }}
                        />
                      }
                    >
                      {reviewTaskTitle(task)}
                    </TextLink>
                    <Tag size="small">{reviewTaskKindLabel(task)}</Tag>
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.batch_column_progress()}>
                  <Progress task={task} />
                </TableCell>
                <TableCell cellLabel={m.corpus_images()} numeric>
                  <Flexbox horizontal align="center" gap={8} justify="flex-end">
                    {task.valImages > 0 ? (
                      <Tag size="small" color="warning">
                        {m.batch_validation_images({ count: task.valImages })}
                      </Tag>
                    ) : null}
                    {formatCount(task.images)}
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.batch_column_created()}>
                  <Flexbox gap={2}>
                    <Timestamp value={task.createdAt} />
                    <Text size="sm" type="secondary">
                      {task.actorName ?? m.deleted_user()}
                    </Text>
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.status_label()}>
                  <Status tone={state.tone}>{state.label()}</Status>
                </TableCell>
              </TableRow>
              {selectedTask === task.id && (
                <TableRow>
                  <TableCell colSpan={5}>{detail}</TableCell>
                </TableRow>
              )}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}

function Progress({ task }: { task: ReviewTaskSummary }) {
  if (task.pending > 0) {
    return (
      <Text>
        {m.batch_progress_open({
          checks: task.pendingCheck,
          certain: task.pending - task.pendingCheck,
        })}
      </Text>
    );
  }
  if (task.unconfirmedScans > 0) return <Text>{m.batch_progress_scan()}</Text>;
  return (
    <Text type="secondary">
      {m.batch_progress_done({
        count: task.applied + task.rejected + task.reverted,
      })}
    </Text>
  );
}
