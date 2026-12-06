import { Link } from "@tanstack/react-router";
import { LoaderCircle, Network } from "lucide-react";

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
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { Timestamp } from "../../ui/Timestamp";
import { formatError, movement, totalError } from "./comparison";
import { movementTone, versionSourceLabel } from "./labels";

export function VersionsTable({ versions }: { versions: VersionOverview[] }) {
  const action = useAsyncAction();
  const confirm = useConfirmDestructive();
  const hasCurrent = versions.some((row) => row.current);
  const comparisonLabel = hasCurrent
    ? m.version_column_comparison()
    : m.version_count_error();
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
          <TableHead>{comparisonLabel}</TableHead>
          <TableHead>{m.version_column_published()}</TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {versions.map(({ version, current, comparison, trainingRunId }) => (
          <TableRow key={version.id}>
            <TableCell cellSlot="title">
              <Flexbox horizontal align="center" gap={8}>
                <IdentifierName id={version.id} />
                {version.retiredAt || !version.artifact ? (
                  <Status tone="neutral">{m.version_source_retired()}</Status>
                ) : (
                  <VersionStatus current={current} comparison={comparison} />
                )}
                {version.artifact && (
                  <Text size="sm">
                    {version.artifact.inference.area === "dish"
                      ? m.version_area_dish()
                      : m.version_area_image()}
                  </Text>
                )}
              </Flexbox>
            </TableCell>
            <TableCell cellLabel={m.version_source_label()}>
              {trainingRunId ? (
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
              ) : (
                versionSourceLabel(version.source)
              )}
            </TableCell>
            <TableCell cellLabel={comparisonLabel}>
              <Flexbox horizontal align="center" gap={8}>
                <CountError comparison={comparison} />
                {!current &&
                  version.artifact &&
                  !version.retiredAt &&
                  !hasCurrent && (
                    <Button
                      size="small"
                      disabled={action.busy}
                      onClick={() =>
                        void action.run(
                          () =>
                            updateCurrentVersion({
                              data: {
                                model: version.modelId,
                                version: version.id,
                              },
                            }),
                          m.version_not_made_current(),
                        )
                      }
                    >
                      {m.version_dialog_confirm()}
                    </Button>
                  )}
                {!current &&
                  version.artifact &&
                  (version.retiredAt ? (
                    <Button
                      size="small"
                      disabled={action.busy}
                      onClick={() =>
                        void action.run(
                          () =>
                            restoreModelVersion({
                              data: {
                                model: version.modelId,
                                version: version.id,
                              },
                            }),
                          m.version_change_failed(),
                        )
                      }
                    >
                      {m.version_restore()}
                    </Button>
                  ) : (
                    <Button
                      size="small"
                      type="text"
                      onClick={() =>
                        confirm({
                          title: m.version_retire(),
                          content: m.version_retire_note(),
                          confirmLabel: m.version_retire(),
                          failure: m.version_change_failed(),
                          onConfirm: async () => {
                            await retireModelVersion({
                              data: {
                                model: version.modelId,
                                version: version.id,
                              },
                            });
                          },
                        })
                      }
                    >
                      {m.version_retire()}
                    </Button>
                  ))}
                {!current &&
                  version.artifact &&
                  !version.retiredAt &&
                  hasCurrent && (
                    <TextLink
                      render={
                        <Link
                          to="/models/$model"
                          params={{ model: version.modelId }}
                          search={{ tab: "versions", version: version.id }}
                        />
                      }
                    >
                      {m.versions_compare()}
                    </TextLink>
                  )}
              </Flexbox>
            </TableCell>
            <TableCell cellLabel={m.version_column_published()}>
              <Timestamp value={version.createdAt} />
            </TableCell>
          </TableRow>
        ))}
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
      <Status tone="warning">{m.version_failed_reads()}</Status>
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
    <Flexbox horizontal align="baseline" gap={8}>
      <Text as="span" type={movementTone(moved)}>
        {current === null
          ? formatError(candidate)
          : m.versions_comparison_error({
              current: formatError(current),
              candidate: formatError(candidate),
            })}
      </Text>
      <Text as="span" type="tertiary">
        {m.versions_image_count({
          count: comparison.scored,
        })}
      </Text>
    </Flexbox>
  );
}
