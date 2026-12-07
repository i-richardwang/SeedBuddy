import { Link } from "@tanstack/react-router";
import { CheckCheck, ListChecks, Play } from "lucide-react";
import { useState } from "react";

import {
  acceptClearSuggestions,
  cancelReviewRun,
} from "../../functions/changesets";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { Button } from "../../ui/kit/Button";
import { Drawer } from "../../ui/kit/Drawer";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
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
import { Tag } from "../../ui/kit/Tag";
import { TextLink } from "../../ui/kit/TextLink";
import { toast } from "../../ui/kit/Toast";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { PageSection } from "../../ui/Page";
import { Timestamp } from "../../ui/Timestamp";
import { ReviewTask } from "../annotation/ReviewTask";
import { ReviewTaskList } from "../annotation/ReviewTaskList";
import {
  type ModelReviewData,
  type ReviewTaskView,
  reviewTaskTitle,
} from "../annotation/review-queue";
import {
  sampleStateLabel,
  sampleStateTone,
  splitLabel,
} from "../corpus/labels";

export function ModelReview({
  model,
  activeRuns,
  tasks,
  images,
  task,
  onCloseTask,
}: Pick<
  ModelReviewData,
  "model" | "activeRuns" | "tasks" | "images" | "task"
> & {
  onCloseTask?: () => void;
}) {
  const confirm = useConfirmDestructive();
  const first = images[0];
  const clearCount = images.reduce(
    (sum, image) => sum + Math.max(0, image.pendingAiCount - image.needsCheck),
    0,
  );
  // Retain last open task during the drawer exit transition.
  const [shownTask, setShownTask] = useState<ReviewTaskView | null>(task);
  if (task && shownTask !== task) setShownTask(task);

  useRouteRefresh(10_000, activeRuns.length > 0);
  const empty = (
    <Empty
      icon={ListChecks}
      title={m.batch_empty()}
      description={m.ai_empty_description()}
      action={
        <Button render={<Link to="/integrations" />}>
          {m.ai_connect_agent()}
        </Button>
      }
    />
  );
  const acceptClear = () =>
    confirm({
      title: m.ai_accept_clear(),
      content: images.some((image) => image.validation)
        ? m.ai_validation_warning()
        : m.ai_accept_clear_description(),
      confirmLabel: m.ai_accept_clear(),
      failure: m.ai_decision_failed(),
      onConfirm: async () => {
        const outcome = await acceptClearSuggestions({
          data: { modelId: model.id },
        });
        toast.success(m.ai_bulk_result(outcome));
      },
    });
  const isAllEmpty =
    images.length === 0 && tasks.length === 0 && activeRuns.length === 0;
  return (
    <>
      {isAllEmpty ? (
        <EmptyPlace variant="outlined">{empty}</EmptyPlace>
      ) : (
        <>
          {activeRuns.length > 0 && (
            <PageSection title={m.ai_active_runs()}>
              <Table narrow="cards" aria-label={m.ai_active_runs()}>
                <TableHeader>
                  <tr>
                    <TableHead>{m.image_label()}</TableHead>
                    <TableHead>{m.ai_run_progress()}</TableHead>
                    <TableHead>{m.ai_run_updated()}</TableHead>
                    <TableHead className="w-28">
                      <span className="sr-only">{m.column_actions()}</span>
                    </TableHead>
                  </tr>
                </TableHeader>
                <TableBody>
                  {activeRuns.map((run) => (
                    <TableRow key={run.id}>
                      <TableCell cellSlot="title">
                        <OverflowTooltip title={run.filename}>
                          <TextLink
                            className="block max-w-80 truncate"
                            render={
                              <Link
                                to="/models/$model/images/$digest"
                                params={{ model: model.id, digest: run.digest }}
                              />
                            }
                          >
                            {run.filename}
                          </TextLink>
                        </OverflowTooltip>
                      </TableCell>
                      <TableCell
                        cellLabel={m.ai_run_progress()}
                        className="whitespace-nowrap"
                      >
                        {m.progress_count(run)}
                      </TableCell>
                      <TableCell
                        cellLabel={m.ai_run_updated()}
                        className="whitespace-nowrap"
                      >
                        <Timestamp value={run.updatedAt} />
                      </TableCell>
                      <TableCell cellSlot="actions" className="text-end">
                        <Button
                          size="small"
                          type="text"
                          danger
                          onClick={() =>
                            confirm({
                              title: m.ai_run_cancel_title({
                                filename: run.filename,
                              }),
                              content: m.ai_run_cancel_detail(),
                              confirmLabel: m.ai_run_cancel(),
                              failure: m.ai_run_cancel_failed(),
                              onConfirm: () =>
                                cancelReviewRun({
                                  data: {
                                    ref: {
                                      modelId: model.id,
                                      digest: run.digest,
                                    },
                                    runId: run.id,
                                  },
                                }),
                            })
                          }
                        >
                          {m.ai_run_cancel()}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </PageSection>
          )}
          <PageSection
            title={m.ai_pending_images_title({ count: images.length })}
            extra={
              first ? (
                <Flexbox horizontal align="center" gap={8} wrap="wrap">
                  <Button
                    icon={CheckCheck}
                    disabled={clearCount === 0}
                    onClick={acceptClear}
                  >
                    {m.ai_accept_clear()}
                  </Button>
                  <Button
                    type="primary"
                    icon={Play}
                    render={
                      <Link
                        to="/models/$model/images/$digest"
                        params={{ model: model.id, digest: first.digest }}
                        search={{ queue: "pending" }}
                      />
                    }
                  >
                    {m.ai_start_review()}
                  </Button>
                </Flexbox>
              ) : undefined
            }
          >
            <Table
              aria-label={m.ai_pending_images_tab()}
              narrow="cards"
              empty={first ? undefined : empty}
            >
              <TableHeader>
                <tr>
                  <TableHead>{m.image_label()}</TableHead>
                  <TableHead>{m.status_label()}</TableHead>
                  <TableHead>{m.ai_suggestions_label()}</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {images.map((image) => (
                  <TableRow key={image.digest} clickable>
                    <TableCell cellSlot="title">
                      <OverflowTooltip title={image.filename}>
                        <TextLink
                          className="block max-w-80 truncate"
                          render={
                            <Link
                              to="/models/$model/images/$digest"
                              params={{ model: model.id, digest: image.digest }}
                              search={{ queue: "pending" }}
                            />
                          }
                        >
                          {image.filename}
                        </TextLink>
                      </OverflowTooltip>
                    </TableCell>
                    <TableCell cellLabel={m.status_label()}>
                      <Flexbox horizontal align="center" gap={8} wrap="wrap">
                        <Status tone={sampleStateTone(image.state)}>
                          {sampleStateLabel(image.state)}
                        </Status>
                        {image.validation ? (
                          <Tag size="small" color="warning">
                            {splitLabel("val")}
                          </Tag>
                        ) : null}
                      </Flexbox>
                    </TableCell>
                    <TableCell cellLabel={m.ai_suggestions_label()}>
                      {image.pendingAiCount === 0
                        ? m.batch_progress_scan()
                        : image.needsCheck > 0
                          ? m.batch_progress_open({
                              checks: image.needsCheck,
                              certain: image.pendingAiCount - image.needsCheck,
                            })
                          : m.ai_pending_summary_clear({
                              count: image.pendingAiCount,
                            })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </PageSection>
          <PageSection title={m.ai_tasks_tab()}>
            <ReviewTaskList
              modelId={model.id}
              tasks={tasks}
              empty={<Empty icon={ListChecks} title={m.ai_tasks_empty()} />}
              selectedTask={task?.summary.id}
            />
          </PageSection>
        </>
      )}
      {shownTask ? (
        <Drawer
          open={task !== null}
          width={560}
          title={reviewTaskTitle(shownTask.summary)}
          onClose={() => onCloseTask?.()}
        >
          <ReviewTask modelId={model.id} {...shownTask} />
        </Drawer>
      ) : null}
    </>
  );
}
