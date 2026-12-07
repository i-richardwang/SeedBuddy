import { Link } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";

import { revertChangeset } from "../../functions/changesets";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { Button } from "../../ui/kit/Button";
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
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { toast } from "../../ui/kit/Toast";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { Timestamp } from "../../ui/Timestamp";
import { type ReviewTaskView, reviewTaskKindLabel } from "./review-queue";

export function ReviewTask({
  modelId,
  summary,
  detail,
}: ReviewTaskView & { modelId: string }) {
  const confirm = useConfirmDestructive();
  const counts = new Map<string, number>();
  const appliedImages = new Set<string>();
  for (const row of detail.ops) {
    if (row.status === "pending")
      counts.set(row.imageId, (counts.get(row.imageId) ?? 0) + 1);
    if (row.status === "applied" && row.conflict !== "later-edit")
      appliedImages.add(row.imageId);
  }
  const canRevert = detail.images.some((row) =>
    row.fullScan
      ? row.scanStatus === "confirmed" &&
        row.confirmedRevisionId !== null &&
        row.confirmedRevisionId === row.revisionId
      : appliedImages.has(row.imageId),
  );
  const revert = () =>
    confirm({
      title: m.ai_revert_task(),
      content: m.ai_revert_task_description(),
      confirmLabel: m.ai_revert_task(),
      failure: m.ai_decision_failed(),
      onConfirm: async () => {
        const outcome = await revertChangeset({
          data: { id: summary.id },
        });
        if (
          outcome.revertedImages > 0 &&
          (outcome.skippedImages > 0 || outcome.skippedOps > 0)
        ) {
          toast.success(
            m.ai_revert_partial({
              reverted: outcome.revertedImages,
              skippedImages: outcome.skippedImages,
              skippedOps: outcome.skippedOps,
            }),
          );
        } else if (outcome.revertedImages > 0) {
          toast.success(m.ai_revert_done({ reverted: outcome.revertedImages }));
        } else {
          toast.error(m.ai_revert_skipped_all());
        }
      },
    });
  return (
    <Flexbox gap={16}>
      <Flexbox
        horizontal
        align="center"
        justify="space-between"
        gap={12}
        wrap="wrap"
      >
        <Flexbox horizontal align="center" gap={8} wrap="wrap">
          <Tag size="small">{reviewTaskKindLabel(summary)}</Tag>
          {summary.valImages > 0 ? (
            <Tag size="small" color="warning">
              {m.batch_validation_images({ count: summary.valImages })}
            </Tag>
          ) : null}
          <Text as="span" size="xs" type="secondary">
            {summary.actorName ?? m.deleted_user()}
          </Text>
          <Text as="span" size="xs" type="tertiary">
            <Timestamp value={summary.createdAt} />
          </Text>
        </Flexbox>
        {canRevert ? (
          <Button size="small" icon={RotateCcw} onClick={revert}>
            {m.ai_revert_task()}
          </Button>
        ) : null}
      </Flexbox>
      <Table aria-label={m.corpus_images()} size="small">
        <TableHeader>
          <tr>
            <TableHead>{m.image_label()}</TableHead>
            <TableHead numeric>{m.ai_suggestions_label()}</TableHead>
          </tr>
        </TableHeader>
        <TableBody>
          {detail.images.map(({ imageId, filename, scanStatus }) => {
            const pendingCount = counts.get(imageId) ?? 0;
            return (
              <TableRow key={imageId} clickable>
                <TableCell cellSlot="title" className="w-full max-w-0">
                  <OverflowTooltip title={filename}>
                    <TextLink
                      className="block min-w-0 truncate"
                      render={
                        <Link
                          to="/models/$model/images/$digest"
                          params={{ model: modelId, digest: imageId }}
                          search={{ task: summary.id }}
                        />
                      }
                    >
                      {filename}
                    </TextLink>
                  </OverflowTooltip>
                </TableCell>
                <TableCell
                  cellLabel={m.ai_suggestions_label()}
                  numeric
                  className="whitespace-nowrap"
                >
                  {pendingCount > 0 ? (
                    formatCount(pendingCount)
                  ) : scanStatus === "pending" ? (
                    m.batch_progress_scan()
                  ) : (
                    <Status tone="success">{m.batch_state_done()}</Status>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Flexbox>
  );
}
