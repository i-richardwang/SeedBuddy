import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import {
  type ProposalState,
  proposalState,
  sortProposals,
} from "../../domain/annotation/changesets";
import { m } from "../../paraglide/messages";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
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
import { OverflowTooltip } from "../../ui/kit/Tooltip";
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
  ProposalState,
  { tone: StatusTone; label: () => string }
>;

export function ReviewTaskList({
  modelId,
  tasks,
  selectedTask,
  empty,
}: {
  modelId: string;
  tasks: readonly ReviewTaskSummary[];
  selectedTask?: string;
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
          <TableHead className="w-10">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {sortProposals(tasks).map((task) => {
          const state = STATES[proposalState(task)];
          const title = reviewTaskTitle(task);
          const selected = selectedTask === task.id;
          return (
            <TableRow
              key={task.id}
              clickable
              data-state={selected ? "selected" : undefined}
            >
              <TableCell cellSlot="title">
                <Flexbox horizontal align="center" gap={8} wrap="wrap">
                  <OverflowTooltip title={title}>
                    <TextLink
                      className="block max-w-80 truncate"
                      render={
                        <Link
                          to="/models/$model"
                          params={{ model: modelId }}
                          aria-expanded={selected}
                          search={{
                            tab: "review",
                            task: selected ? undefined : task.id,
                          }}
                        />
                      }
                    >
                      {title}
                    </TextLink>
                  </OverflowTooltip>
                  {task.title ? (
                    <Tag size="small">{reviewTaskKindLabel(task)}</Tag>
                  ) : null}
                </Flexbox>
              </TableCell>
              <TableCell cellLabel={m.batch_column_progress()}>
                <Flexbox horizontal align="center" gap={8} wrap="wrap">
                  <Progress task={task} />
                  {task.valImages > 0 ? (
                    <Tag size="small" color="warning">
                      {m.batch_validation_images({ count: task.valImages })}
                    </Tag>
                  ) : null}
                </Flexbox>
              </TableCell>
              <TableCell
                cellLabel={m.corpus_images()}
                numeric
                className="whitespace-nowrap"
              >
                {formatCount(task.images)}
              </TableCell>
              <TableCell
                cellLabel={m.batch_column_created()}
                className="whitespace-nowrap"
              >
                <Flexbox gap={4}>
                  <Timestamp value={task.createdAt} />
                  <Text size="xs" type="secondary">
                    {task.actorName ?? m.deleted_user()}
                  </Text>
                </Flexbox>
              </TableCell>
              <TableCell
                cellLabel={m.status_label()}
                className="whitespace-nowrap"
              >
                <Status tone={state.tone}>{state.label()}</Status>
              </TableCell>
              <TableCell cellSlot="actions" className="text-end">
                <Text
                  as="span"
                  type="tertiary"
                  className="inline-flex items-center"
                >
                  <Icon icon={ChevronRight} size={14} />
                </Text>
              </TableCell>
            </TableRow>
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
