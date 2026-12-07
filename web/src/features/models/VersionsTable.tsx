import { Link } from "@tanstack/react-router";
import { Archive, LoaderCircle, Network, RotateCcw } from "lucide-react";
import { useState } from "react";

import { identifierLabel } from "../../domain/identifiers/schema";
import { isReading } from "../../domain/models/comparison";
import type {
  VersionComparison,
  VersionOverview,
} from "../../domain/models/read-model";
import {
  restoreModelVersion,
  retireModelVersion,
  updateCurrentVersion,
} from "../../functions/models";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { IdentifierName } from "../../ui/IdentifierName";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Button } from "../../ui/kit/Button";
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
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { Tooltip } from "../../ui/kit/Tooltip";
import { Timestamp } from "../../ui/Timestamp";
import { formatError, movement, totalError } from "./comparison";
import { movementTone, versionSourceLabel } from "./labels";

export function VersionsTable({ versions }: { versions: VersionOverview[] }) {
  const action = useAsyncAction();
  const [busyVersionId, setBusyVersionId] = useState<string | null>(null);
  const confirm = useConfirmDestructive();
  const hasCurrent = versions.some((row) => row.current);
  const comparisonLabel = hasCurrent
    ? m.version_column_comparison()
    : m.version_count_error();
  const areas = new Set(
    versions.flatMap((row) =>
      row.version.artifact ? [row.version.artifact.inference.area] : [],
    ),
  );
  const hasMixedAreas = areas.size > 1;
  useRouteRefresh(
    10_000,
    versions.some(
      (item) =>
        item.version.artifact &&
        !item.version.retiredAt &&
        item.comparison !== null &&
        isReading(item.comparison),
    ),
  );
  return (
    <Table
      aria-label={m.model_versions()}
      narrow="cards"
      empty={
        versions.length === 0 ? (
          <Empty icon={Network} title={m.versions_empty()} />
        ) : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableHead>{m.version_label()}</TableHead>
          <TableHead>{m.version_source_label()}</TableHead>
          <TableHead numeric>{comparisonLabel}</TableHead>
          <TableHead>{m.version_column_published()}</TableHead>
          <TableHead className="w-36">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {versions.map(({ version, current, comparison, trainingRunId }) => {
          const canCompare =
            !current && Boolean(version.artifact) && !version.retiredAt;
          const isRowBusy = busyVersionId === version.id;
          const makeCurrent = () => {
            setBusyVersionId(version.id);
            void action
              .run(
                () =>
                  updateCurrentVersion({
                    data: {
                      model: version.modelId,
                      version: version.id,
                    },
                  }),
                m.version_not_made_current(),
              )
              .finally(() => setBusyVersionId(null));
          };
          const retire = () =>
            confirm({
              title: m.version_retire_title(),
              content: m.version_retire_note(),
              confirmLabel: m.version_retire_confirm(),
              failure: m.version_change_failed(),
              onConfirm: async () => {
                await retireModelVersion({
                  data: {
                    model: version.modelId,
                    version: version.id,
                  },
                });
              },
            });
          const restore = () => {
            setBusyVersionId(version.id);
            void action
              .run(
                () =>
                  restoreModelVersion({
                    data: {
                      model: version.modelId,
                      version: version.id,
                    },
                  }),
                m.version_change_failed(),
              )
              .finally(() => setBusyVersionId(null));
          };
          const canRetire = !current && version.artifact && !version.retiredAt;
          return (
            <TableRow key={version.id}>
              <TableCell cellSlot="title" className="whitespace-nowrap">
                <Flexbox horizontal align="center" gap={8} wrap="wrap">
                  <IdentifierName id={version.id} />
                  {version.retiredAt || !version.artifact ? (
                    <Status tone="neutral">{m.version_source_retired()}</Status>
                  ) : (
                    <VersionStatus current={current} comparison={comparison} />
                  )}
                  {hasMixedAreas && version.artifact ? (
                    <Tag size="small">
                      {version.artifact.inference.area === "dish"
                        ? m.version_area_dish()
                        : m.version_area_image()}
                    </Tag>
                  ) : null}
                </Flexbox>
              </TableCell>
              <TableCell
                cellLabel={m.version_source_label()}
                className="whitespace-nowrap"
              >
                {trainingRunId ? (
                  <Tooltip title={identifierLabel(trainingRunId)}>
                    <TextLink
                      render={
                        <Link
                          to="/models/$model/runs/$runId"
                          params={{
                            model: version.modelId,
                            runId: trainingRunId,
                          }}
                        />
                      }
                    >
                      {versionSourceLabel(version.source)}
                    </TextLink>
                  </Tooltip>
                ) : (
                  versionSourceLabel(version.source)
                )}
              </TableCell>
              <TableCell
                cellLabel={comparisonLabel}
                numeric
                className="whitespace-nowrap"
              >
                <CountError comparison={comparison} />
              </TableCell>
              <TableCell
                cellLabel={m.version_column_published()}
                className="whitespace-nowrap"
              >
                <Timestamp value={version.createdAt} />
              </TableCell>
              <TableCell cellSlot="actions" className="text-end">
                <Flexbox horizontal align="center" justify="flex-end" gap={4}>
                  {canCompare && hasCurrent ? (
                    <Button
                      size="small"
                      render={
                        <Link
                          to="/models/$model"
                          params={{ model: version.modelId }}
                          search={{ tab: "versions", version: version.id }}
                        />
                      }
                    >
                      {m.versions_compare()}
                    </Button>
                  ) : null}
                  {canCompare && !hasCurrent ? (
                    <Button
                      size="small"
                      loading={isRowBusy}
                      disabled={action.busy}
                      onClick={makeCurrent}
                    >
                      {m.version_dialog_confirm()}
                    </Button>
                  ) : null}
                  {!current && version.artifact && version.retiredAt ? (
                    <Button
                      size="small"
                      icon={RotateCcw}
                      loading={isRowBusy}
                      disabled={action.busy}
                      onClick={restore}
                    >
                      {m.version_restore()}
                    </Button>
                  ) : null}
                  {canRetire ? (
                    <ActionIcon
                      icon={Archive}
                      size="small"
                      danger
                      title={m.version_retire_confirm()}
                      disabled={action.busy}
                      onClick={retire}
                    />
                  ) : null}
                </Flexbox>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function VersionStatus({
  current,
  comparison,
}: {
  current: boolean;
  comparison: VersionComparison | null;
}) {
  if (current) return <Status tone="success">{m.versions_current()}</Status>;
  if (!comparison) return null;
  if (!isReading(comparison))
    return comparison.candidate.failed || comparison.current?.failed ? (
      <Tooltip title={m.version_failed_reads()}>
        <Status tone="warning">{m.failed_label()}</Status>
      </Tooltip>
    ) : null;
  return (
    <Status tone="info" icon={LoaderCircle} spin>
      {m.versions_comparing({
        read: comparison.candidate.read,
        total: comparison.heldOut,
      })}
    </Status>
  );
}

function CountError({ comparison }: { comparison: VersionComparison | null }) {
  const accuracy = comparison?.accuracy;
  if (!comparison || !accuracy) return <Absent />;
  const candidate = totalError(accuracy.candidate);
  const current = accuracy.current ? totalError(accuracy.current) : null;
  const moved = current === null ? "none" : movement(current, candidate);
  return (
    <Tooltip title={m.versions_image_count({ count: comparison.scored })}>
      <Flexbox
        horizontal
        align="baseline"
        justify="flex-end"
        gap={8}
        className="whitespace-nowrap"
      >
        <Text as="span" type={movementTone(moved)}>
          {current === null
            ? formatError(candidate)
            : m.versions_comparison_error({
                current: formatError(current),
                candidate: formatError(candidate),
              })}
        </Text>
        <Text as="span" size="xs" type="tertiary">
          {m.versions_image_count({ count: comparison.scored })}
        </Text>
      </Flexbox>
    </Tooltip>
  );
}
