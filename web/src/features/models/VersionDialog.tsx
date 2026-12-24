import { Link } from "@tanstack/react-router";
import { useState } from "react";

import type { SummaryMeasure } from "../../domain/experiments/statistic";
import type {
  FollowingExperiment,
  VersionPreview,
} from "../../domain/experiments/version-preview";
import { identifierLabel } from "../../domain/identifiers/schema";
import {
  classCount,
  type Tally,
  unfoundClasses,
} from "../../domain/models/classes";
import {
  countError,
  isCounted,
  isReading,
} from "../../domain/models/comparison";
import type {
  ComparedImage,
  ComparedReading,
  CountAccuracy,
  VersionComparisonDetail,
} from "../../domain/models/read-model";
import type { Model, ModelVersion } from "../../domain/models/schema";
import { updateCurrentVersion } from "../../functions/models";
import { m } from "../../paraglide/messages";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Disclosure } from "../../ui/kit/Disclosure";
import { Drawer } from "../../ui/kit/Drawer";
import { Flexbox } from "../../ui/kit/Flex";
import { Form } from "../../ui/kit/Form";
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
import { OverflowTooltip, Tooltip } from "../../ui/kit/Tooltip";
import { formatList } from "../../ui/lists";
import { classLabel } from "../../ui/model-names";
import {
  formatCount,
  formatCountChange,
  formatDecimal,
} from "../../ui/numbers";
import { summaryMeasureLabel } from "../experiments/labels";
import {
  formatError,
  formatErrorChange,
  movement,
  totalError,
} from "./comparison";
import { movementTone } from "./labels";

const FORM_ID = "make-version-current";

export function VersionDialog({
  model,
  version,
  trainingRunId,
  comparison,
  onClose,
}: {
  model: Model;
  version: ModelVersion | null;
  trainingRunId: string | null;
  comparison: VersionComparisonDetail | null;
  onClose: () => void;
}) {
  const open = version !== null;
  // Keep the last non-null version rendered during the drawer close transition.
  const [shown, setShown] = useState({ version, comparison, trainingRunId });
  if (
    open &&
    (shown.version !== version ||
      shown.comparison !== comparison ||
      shown.trainingRunId !== trainingRunId)
  ) {
    setShown({ version, comparison, trainingRunId });
  }
  return shown.version ? (
    <VersionSession
      key={shown.version.id}
      model={model}
      version={shown.version}
      trainingRunId={shown.trainingRunId}
      comparison={shown.comparison}
      open={open}
      onClose={onClose}
    />
  ) : null;
}

function VersionSession({
  model,
  version,
  trainingRunId,
  comparison,
  open,
  onClose,
}: {
  model: Model;
  version: ModelVersion;
  trainingRunId: string | null;
  comparison: VersionComparisonDetail | null;
  open: boolean;
  onClose: () => void;
}) {
  const { busy, run } = useAsyncAction();
  const label = identifierLabel(version.id);
  const unfound = unfoundClasses(model.classes, version.classes);

  if (!version.artifact || version.retiredAt)
    return (
      <Drawer
        open={open}
        width={520}
        title={m.version_dialog_title({ version: label })}
        onClose={onClose}
      >
        <Text>{m.version_source_retired()}</Text>
      </Drawer>
    );

  const submit = () => {
    void run(
      () =>
        updateCurrentVersion({
          data: { model: model.id, version: version.id },
        }),
      m.version_not_made_current(),
      {
        onSuccess: onClose,
      },
    );
  };

  return (
    <Drawer
      open={open}
      width={720}
      title={m.version_dialog_title({ version: label })}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {m.ui_cancel()}
          </Button>
          <Button
            type="primary"
            form={FORM_ID}
            htmlType="submit"
            loading={busy}
          >
            {m.version_dialog_confirm()}
          </Button>
        </>
      }
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Flexbox horizontal align="center" gap={8} wrap="wrap">
          <Tag size="small">
            {version.artifact.inference.area === "dish"
              ? m.version_area_dish()
              : m.version_area_image()}
          </Tag>
          {trainingRunId ? (
            <TextLink
              render={
                <Link
                  to="/models/$model/runs/$runId"
                  params={{ model: model.id, runId: trainingRunId }}
                  search={{ version: version.id }}
                />
              }
            >
              {m.training_view_record()}
            </TextLink>
          ) : null}
        </Flexbox>
        {unfound.length > 0 ? (
          <Alert
            type="warning"
            title={m.version_dialog_unfound_classes({
              classes: formatList(
                unfound.map((name) => classLabel(name, model.id)),
              ),
            })}
          />
        ) : null}
        {comparison &&
        (comparison.impact.followingExperiments.length > 0 ||
          comparison.impact.unaffectedExperimentsCount > 0) ? (
          <Block variant="filled" padding={12} gap={8}>
            <Text weight="medium">
              {m.version_impact_follow({
                count: comparison.impact.followingExperiments.length,
              })}
            </Text>
            {comparison.impact.followingExperiments.length > 0 ? (
              <Flexbox gap={8}>
                {comparison.impact.followingExperiments.map((experiment) => (
                  <ExperimentImpact
                    key={experiment.id}
                    experiment={experiment}
                    modelId={model.id}
                  />
                ))}
              </Flexbox>
            ) : null}
            {comparison.impact.unaffectedExperimentsCount > 0 ? (
              <Text size="xs" type="tertiary">
                {m.version_impact_unaffected({
                  count: comparison.impact.unaffectedExperimentsCount,
                })}
              </Text>
            ) : null}
          </Block>
        ) : null}
        {comparison &&
        comparison.heldOut > 0 &&
        comparison.unknownTrainingOverlap ? (
          <Alert
            type="warning"
            title={m.version_dialog_import_overlap_warning()}
          />
        ) : null}
        {comparison && comparison.sharedUnitLeakageCount > 0 ? (
          <Alert
            type="warning"
            title={m.version_dialog_shared_unit_warning({
              count: comparison.sharedUnitLeakageCount,
            })}
          />
        ) : null}
        {comparison && comparison.heldOut > 0 ? (
          <Comparison
            version={version.id}
            model={model}
            comparison={comparison}
          />
        ) : (
          <Text type="secondary">{m.version_dialog_no_comparison()}</Text>
        )}
        {version.source.kind === "import" ? (
          <Disclosure title={m.details_label()}>
            <Text size="xs" type="secondary">
              {m.version_imported_provenance({
                description: version.source.provenance.corpus.description,
              })}
            </Text>
          </Disclosure>
        ) : null}
        <Text size="xs" type="tertiary">
          {m.version_dialog_effect()}
        </Text>
      </Form>
    </Drawer>
  );
}

/** One experiment that would move to the new version, and what its results would do. */
function ExperimentImpact({
  experiment: { name, coverage, missingClasses, preview },
  modelId,
}: {
  experiment: FollowingExperiment;
  modelId: string;
}) {
  const { previewed, total } = coverage;
  return (
    <Flexbox gap={4}>
      <Text size="xs" type="secondary">
        {m.version_impact_photos({ name, count: total })}
      </Text>
      {missingClasses.length > 0 ? (
        <Text size="xs" type="warning">
          {m.version_impact_missing_classes({
            classes: formatList(
              missingClasses.map((item) => classLabel(item, modelId)),
            ),
          })}
        </Text>
      ) : null}
      {total > 0 ? (
        <Text size="xs" type="tertiary">
          {m.version_impact_read({
            read: formatCount(previewed),
            waiting: formatCount(total - previewed),
          })}
        </Text>
      ) : null}
      {preview
        ? (["count", "rate"] as const).map((measure) => (
            <MeasureImpact key={measure} preview={preview} measure={measure} />
          ))
        : null}
    </Flexbox>
  );
}

function MeasureImpact({
  preview,
  measure,
}: {
  preview: VersionPreview;
  measure: SummaryMeasure;
}) {
  const { changed, lost, gained, meanShift, meansLost, meansGained } =
    preview[measure];
  const shift = formatDecimal(
    (meanShift ?? 0) * (measure === "rate" ? 100 : 1),
    1,
  );
  const changes = [
    changed > 0 && m.version_impact_changed({ count: formatCount(changed) }),
    lost > 0 && m.version_impact_lost({ count: formatCount(lost) }),
    gained > 0 && m.version_impact_gained({ count: formatCount(gained) }),
    // A shift too small to show reads as none. No shift at all to work out is said as such.
    meanShift === null
      ? m.version_impact_no_mean()
      : shift !== formatDecimal(0, 1) &&
        m.version_impact_shift({
          value:
            measure === "rate" ? m.composition_points({ value: shift }) : shift,
        }),
    meansLost > 0 &&
      m.version_impact_means_lost({ count: formatCount(meansLost) }),
    meansGained > 0 &&
      m.version_impact_means_gained({ count: formatCount(meansGained) }),
  ].filter((change) => change !== false);
  return (
    <Text size="xs" type={lost + meansLost > 0 ? "warning" : "secondary"}>
      {m.version_impact_measure({
        measure: summaryMeasureLabel(measure, preview.rateKind),
        changes: changes.length
          ? changes.join(" · ")
          : m.version_impact_unchanged(),
      })}
    </Text>
  );
}

function Comparison({
  version,
  model,
  comparison,
}: {
  model: Model;
  version: string;
  comparison: VersionComparisonDetail;
}) {
  const { heldOut, candidate, current, accuracy, currentVersionId } =
    comparison;
  const total = heldOut;
  const failed = comparison.images.filter(
    (image) => image.candidate === "failed" || image.current === "failed",
  ).length;
  const currentLabel =
    currentVersionId === null
      ? null
      : m.version_dialog_column_current({
          version: identifierLabel(currentVersionId),
        });
  return (
    <Flexbox gap={12}>
      <Text type="secondary">
        {m.version_dialog_validation_images({
          count: heldOut,
          hasCurrent: currentVersionId === null ? "no" : "yes",
        })}
      </Text>
      {isReading(comparison) ? (
        <Text size="xs" type="tertiary">
          {current
            ? m.version_dialog_reading({
                candidate: candidate.read,
                current: current.read,
                total,
              })
            : m.version_dialog_reading_alone({
                candidate: candidate.read,
                total,
              })}
        </Text>
      ) : null}
      {failed > 0 ? (
        <Text size="xs" type="warning">
          {m.version_dialog_failed({ count: failed })}
        </Text>
      ) : null}
      {accuracy ? (
        <AccuracyTable
          model={model.id}
          classes={model.classes}
          candidate={accuracy.candidate}
          current={
            currentLabel && accuracy.current
              ? { label: currentLabel, accuracy: accuracy.current }
              : null
          }
        />
      ) : (
        <Text type="tertiary">
          {isReading(comparison)
            ? m.version_dialog_waiting()
            : m.version_no_score()}
        </Text>
      )}
      <ImageTable
        version={version}
        model={model.id}
        classes={model.classes}
        currentLabel={currentLabel}
        images={comparison.images}
      />
    </Flexbox>
  );
}

function AccuracyTable({
  model,
  classes,
  candidate,
  current,
}: {
  model: string;
  classes: readonly string[];
  candidate: CountAccuracy;
  current: { label: string; accuracy: CountAccuracy } | null;
}) {
  const rows = [
    {
      key: "total",
      headline: true,
      label: m.version_dialog_total_error(),
      error: totalError,
    },
    ...classes.map((name) => ({
      key: name,
      headline: false,
      label: m.version_dialog_mean_error({ class: classLabel(name, model) }),
      error: (accuracy: CountAccuracy) => accuracy.meanError[name] ?? 0,
    })),
  ];
  return (
    <Table aria-label={m.version_dialog_metric()} size="small" narrow="cards">
      <TableHeader>
        <tr>
          <TableHead>{m.version_dialog_metric()}</TableHead>
          {current ? <TableHead numeric>{current.label}</TableHead> : null}
          <TableHead numeric>{m.version_dialog_column_candidate()}</TableHead>
          {current ? <TableHead numeric>{m.change_label()}</TableHead> : null}
        </tr>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell cellSlot="title" className="whitespace-nowrap">
              <Text as="span" weight={row.headline ? "semibold" : undefined}>
                {row.label}
              </Text>
            </TableCell>
            {current ? (
              <TableCell cellLabel={current.label} numeric>
                <Text as="span" weight={row.headline ? "semibold" : undefined}>
                  {formatError(row.error(current.accuracy))}
                </Text>
              </TableCell>
            ) : null}
            <TableCell cellLabel={m.version_dialog_column_candidate()} numeric>
              <Text as="span" weight={row.headline ? "semibold" : undefined}>
                {formatError(row.error(candidate))}
              </Text>
            </TableCell>
            {current ? (
              <TableCell cellLabel={m.change_label()} numeric>
                <ErrorChange
                  from={row.error(current.accuracy)}
                  to={row.error(candidate)}
                />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ErrorChange({ from, to }: { from: number; to: number }) {
  const moved = movement(from, to);
  return (
    <Text as="span" type={movementTone(moved)}>
      {formatErrorChange(moved === "none" ? 0 : to - from)}
    </Text>
  );
}

function errorOf(
  classes: readonly string[],
  image: ComparedImage,
  reading: ComparedReading,
): number {
  return isCounted(reading) ? countError(classes, image.reviewed, reading) : -1;
}

function totalCount(classes: readonly string[], tally: Tally): number {
  return classes.reduce((sum, name) => sum + classCount(tally, name), 0);
}

function ImageTable({
  version,
  model,
  classes,
  currentLabel,
  images,
}: {
  classes: readonly string[];
  currentLabel: string | null;
  model: string;
  version: string;
  images: readonly ComparedImage[];
}) {
  const sorted = [...images].sort(
    (left, right) =>
      Math.max(
        errorOf(classes, right, right.candidate),
        errorOf(classes, right, right.current),
      ) -
      Math.max(
        errorOf(classes, left, left.candidate),
        errorOf(classes, left, left.current),
      ),
  );
  const reviewedLabel = m.reviewed_label();
  const candidateLabel = m.version_dialog_column_candidate();

  return (
    <Disclosure
      title={m.version_dialog_images()}
      description={
        classes.length > 1
          ? m.version_dialog_images_description_multiclass()
          : m.version_dialog_images_description()
      }
    >
      <Table aria-label={m.version_dialog_images()} size="small" narrow="cards">
        <TableHeader>
          <tr>
            <TableHead>{m.image_label()}</TableHead>
            <TableHead numeric>{reviewedLabel}</TableHead>
            {currentLabel ? (
              <TableHead numeric>{currentLabel}</TableHead>
            ) : null}
            <TableHead numeric>{candidateLabel}</TableHead>
          </tr>
        </TableHeader>
        <TableBody>
          {sorted.map((image) => {
            const reviewedTotal = totalCount(classes, image.reviewed);
            const reviewedDetail =
              classes.length > 1
                ? classes
                    .map((name) =>
                      m.version_dialog_class_value({
                        class: classLabel(name, model),
                        value: formatCount(classCount(image.reviewed, name)),
                      }),
                    )
                    .join(" · ")
                : undefined;
            return (
              <TableRow key={image.digest}>
                <TableCell cellSlot="title">
                  <ImageName version={version} model={model} image={image} />
                </TableCell>
                <TableCell cellLabel={reviewedLabel} numeric>
                  <Tooltip title={reviewedDetail}>
                    <span>{formatCount(reviewedTotal)}</span>
                  </Tooltip>
                </TableCell>
                {currentLabel ? (
                  <ReadingSummaryCell
                    model={model}
                    classes={classes}
                    column={currentLabel}
                    reviewed={image.reviewed}
                    reading={image.current}
                  />
                ) : null}
                <ReadingSummaryCell
                  model={model}
                  classes={classes}
                  column={candidateLabel}
                  reviewed={image.reviewed}
                  reading={image.candidate}
                />
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Disclosure>
  );
}

function ImageName({
  version,
  model,
  image,
}: {
  version: string;
  model: string;
  image: ComparedImage;
}) {
  return (
    <OverflowTooltip title={image.filename}>
      <TextLink
        className="block max-w-44 truncate"
        render={
          <Link
            to="/models/$model/images/$digest"
            params={{ model, digest: image.digest }}
            search={{ show: "detection", version }}
          />
        }
      >
        {image.filename}
      </TextLink>
    </OverflowTooltip>
  );
}

function ReadingSummaryCell({
  model,
  classes,
  column,
  reviewed,
  reading,
}: {
  model: string;
  classes: readonly string[];
  column: string;
  reviewed: Tally;
  reading: ComparedReading;
}) {
  if (reading === null || reading === "failed") {
    return (
      <TableCell cellLabel={column} numeric className="whitespace-nowrap">
        {reading === null ? (
          <Text as="span" type="quaternary">
            {m.version_dialog_pending()}
          </Text>
        ) : (
          <Text as="span" type="warning">
            {m.version_dialog_failed_cell()}
          </Text>
        )}
      </TableCell>
    );
  }
  const absError = countError(classes, reviewed, reading);
  const netOff = totalCount(classes, reading) - totalCount(classes, reviewed);
  const detail =
    classes.length > 1
      ? classes
          .map((name) => {
            const off = classCount(reading, name) - classCount(reviewed, name);
            return m.version_dialog_class_value({
              class: classLabel(name, model),
              value: formatCountChange(off),
            });
          })
          .join(" · ")
      : undefined;
  return (
    <TableCell cellLabel={column} numeric className="whitespace-nowrap">
      <Tooltip title={detail}>
        <Text as="span" type={absError === 0 ? "quaternary" : undefined}>
          {classes.length > 1
            ? absError === 0
              ? "0"
              : formatCount(absError)
            : formatCountChange(netOff)}
        </Text>
      </Tooltip>
    </TableCell>
  );
}
