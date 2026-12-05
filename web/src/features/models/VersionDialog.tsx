import { Link } from "@tanstack/react-router";
import { useState } from "react";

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
import { FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { CopyButton } from "../../ui/kit/CopyButton";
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
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { formatList } from "../../ui/lists";
import { classLabel } from "../../ui/model-names";
import { formatCount, formatCountChange } from "../../ui/numbers";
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
  // Keep the last non-null version rendered during the dialog close transition.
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
      <FormDialog
        open={open}
        onClose={onClose}
        title={m.version_dialog_title({ version: label })}
        busy={false}
      >
        <Text>{m.version_source_retired()}</Text>
      </FormDialog>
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
    <FormDialog
      open={open}
      onClose={onClose}
      title={m.version_dialog_title({ version: label })}
      okText={m.version_dialog_confirm()}
      formId={FORM_ID}
      busy={busy}
      width="wide"
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Flexbox gap={16}>
          <Text size="sm">
            {version.artifact.inference.area === "dish"
              ? m.version_area_dish()
              : m.version_area_image()}
          </Text>
          {version.source.kind === "import" ? (
            <Text type="secondary">
              {m.version_imported_provenance({
                description: version.source.provenance.corpus.description,
              })}
            </Text>
          ) : null}
          {trainingRunId && (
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
          )}
          {unfound.length > 0 ? (
            <Text type="secondary">
              {m.version_dialog_unfound_classes({
                classes: formatList(
                  unfound.map((name) => classLabel(name, model.id)),
                ),
              })}
            </Text>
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
                <Flexbox gap={4}>
                  {comparison.impact.followingExperiments.map((experiment) => (
                    <Text key={experiment.id} size="sm" type="secondary">
                      {m.version_impact_photos({
                        name: experiment.name,
                        count: experiment.unconfirmedPhotos,
                      })}
                    </Text>
                  ))}
                </Flexbox>
              ) : null}
              {comparison.impact.unaffectedExperimentsCount > 0 ? (
                <Text size="sm" type="tertiary">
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
          {comparison && comparison.heldOut > 0 ? (
            <Comparison
              version={version.id}
              model={model}
              comparison={comparison}
            />
          ) : (
            <Text type="secondary">{m.version_dialog_no_comparison()}</Text>
          )}
          <Text type="tertiary">{m.version_dialog_effect()}</Text>
        </Flexbox>
      </Form>
    </FormDialog>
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
      <Flexbox gap={4}>
        <Text type="secondary">
          {m.version_dialog_validation_images({
            count: heldOut,
            hasCurrent: currentVersionId === null ? "no" : "yes",
          })}
        </Text>
      </Flexbox>
      {isReading(comparison) ? (
        <Text type="tertiary">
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
        <Text type="warning">{m.version_dialog_failed({ count: failed })}</Text>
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
    ...classes.map((name) => ({
      key: name,
      label: m.version_dialog_mean_error({ class: classLabel(name, model) }),
      error: (accuracy: CountAccuracy) => accuracy.meanError[name] ?? 0,
    })),
    {
      key: "total",
      label: m.version_dialog_total_error(),
      error: totalError,
    },
  ];
  return (
    <Table aria-label={m.version_dialog_metric()} size="small">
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
            <TableCell className="whitespace-nowrap">{row.label}</TableCell>
            {current ? (
              <TableCell numeric>
                {formatError(row.error(current.accuracy))}
              </TableCell>
            ) : null}
            <TableCell numeric>{formatError(row.error(candidate))}</TableCell>
            {current ? (
              <TableCell numeric>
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
  const groups = currentLabel
    ? [reviewedLabel, currentLabel, candidateLabel]
    : [reviewedLabel, candidateLabel];
  return (
    <Form.Group title={m.version_dialog_images()}>
      <Text type="tertiary">{m.version_dialog_images_description()}</Text>
      <Table aria-label={m.version_dialog_images()} size="small" narrow="cards">
        <TableHeader>
          <tr>
            <TableHead rowSpan={2}>{m.image_label()}</TableHead>
            {groups.map((group) => (
              <TableHead key={group} colSpan={classes.length}>
                {group}
              </TableHead>
            ))}
            <TableHead rowSpan={2} className="w-12">
              <span className="sr-only">{m.column_actions()}</span>
            </TableHead>
          </tr>
          <tr>
            {groups.flatMap((group) =>
              classes.map((name) => (
                <TableHead key={`${group}:${name}`} numeric>
                  {classLabel(name, model)}
                </TableHead>
              )),
            )}
          </tr>
        </TableHeader>
        <TableBody>
          {sorted.map((image) => (
            <TableRow key={image.digest}>
              <TableCell cellSlot="title">
                <ImageName version={version} model={model} image={image} />
              </TableCell>
              {classes.map((name) => (
                <TableCell
                  key={name}
                  cellLabel={m.version_dialog_cell_label({
                    column: reviewedLabel,
                    class: classLabel(name, model),
                  })}
                  numeric
                >
                  {formatCount(classCount(image.reviewed, name))}
                </TableCell>
              ))}
              {currentLabel ? (
                <ReadingCells
                  model={model}
                  classes={classes}
                  column={currentLabel}
                  reviewed={image.reviewed}
                  reading={image.current}
                />
              ) : null}
              <ReadingCells
                model={model}
                classes={classes}
                column={candidateLabel}
                reviewed={image.reviewed}
                reading={image.candidate}
              />
              <TableCell cellSlot="actions" className="text-end">
                <CopyButton content={image.digest} title={m.image_copy_id()} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Form.Group>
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
    <TextLink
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
  );
}

function ReadingCells({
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
      <TableCell cellLabel={column} colSpan={classes.length} numeric>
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
  return classes.map((name) => {
    const off = classCount(reading, name) - classCount(reviewed, name);
    return (
      <TableCell
        key={name}
        cellLabel={m.version_dialog_cell_label({
          column,
          class: classLabel(name, model),
        })}
        numeric
      >
        <Text as="span" type={off === 0 ? "quaternary" : undefined}>
          {formatCountChange(off)}
        </Text>
      </TableCell>
    );
  });
}
