import type { SheetCell } from "../../domain/experiments/read-model";
import { identifierLabel } from "../../domain/identifiers/schema";
import { classCount, type Tally } from "../../domain/models/classes";
import { m } from "../../paraglide/messages";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Text } from "../../ui/kit/Text";
import { formatCount } from "../../ui/numbers";
import { Timestamp } from "../../ui/Timestamp";
import { pictureSrc, previewSrc } from "../../ui/viewport/picture";
import { classCountsLabel, exclusionNote, uncertaintyNote } from "./labels";

/**
 * What a result version kept behind one unit's number on one day. Everything here comes from the
 * version itself: the experiment's own page shows what the unit reads today.
 */
export function KeptEvidence({
  unit,
  cell: { image, manual, exclusion },
  classes,
  modelId,
}: {
  unit: string;
  cell: SheetCell;
  /** The model's classes, as the version names them. */
  classes: readonly string[];
  modelId: string;
}) {
  if (!image && !manual && !exclusion)
    return <Text type="secondary">{m.evidence_absent_unrecorded()}</Text>;
  return (
    <div className="flex flex-wrap items-start gap-4">
      {image ? (
        <a
          href={pictureSrc(image.digest)}
          target="_blank"
          rel="noreferrer"
          title={m.evidence_open_photo({ unit })}
        >
          <img
            alt={m.evidence_open_photo({ unit })}
            className="aspect-square w-36 object-cover"
            decoding="async"
            loading="lazy"
            src={previewSrc(image.digest)}
          />
        </a>
      ) : null}
      <div className="min-w-64 flex-1">
        <Descriptions>
          {image ? (
            <>
              <DescriptionsItem label={m.evidence_photo()}>
                {image.filename}
              </DescriptionsItem>
              <PhotoReading image={image} classes={classes} modelId={modelId} />
              <DescriptionsItem label={m.evidence_dish()}>
                {image.dish
                  ? m.evidence_dish_circle({
                      x: formatCount(Math.round(image.dish.x)),
                      y: formatCount(Math.round(image.dish.y)),
                      radius: formatCount(Math.round(image.dish.radius)),
                    })
                  : m.evidence_dish_none()}
              </DescriptionsItem>
            </>
          ) : null}
          {manual ? (
            <DescriptionsItem
              label={m.evidence_source_manual({
                number: formatCount(manual.number),
              })}
            >
              <span className="flex flex-col">
                <span>{classCountsLabel(manual.tally, modelId)}</span>
                <Text as="span" size="xs" type="tertiary">
                  {manual.recordedBy === null ? null : (
                    <>
                      {manual.recordedBy}
                      {" · "}
                    </>
                  )}
                  <Timestamp value={manual.recordedAt} />
                  {" · "}
                  {m.evidence_revision({ id: manual.revisionId })}
                </Text>
              </span>
            </DescriptionsItem>
          ) : null}
          {exclusion ? (
            <DescriptionsItem label={m.evidence_excluded()}>
              {exclusionNote(exclusion)}
            </DescriptionsItem>
          ) : null}
        </Descriptions>
      </div>
    </div>
  );
}

function PhotoReading({
  image,
  classes,
  modelId,
}: {
  image: NonNullable<SheetCell["image"]>;
  classes: readonly string[];
  modelId: string;
}) {
  // A class that was looked for and not found is a zero; one never looked for is left out.
  const counts = (tally: Tally, looked: readonly string[]) =>
    classCountsLabel(
      Object.fromEntries(looked.map((name) => [name, classCount(tally, name)])),
      modelId,
    );
  if (image.annotationTally)
    return (
      <DescriptionsItem label={m.evidence_annotation()}>
        <span className="flex flex-col">
          <span>{counts(image.annotationTally, classes)}</span>
          {image.annotationRevisionId ? (
            <Text as="span" size="xs" type="tertiary">
              {m.evidence_revision({ id: image.annotationRevisionId })}
            </Text>
          ) : null}
        </span>
      </DescriptionsItem>
    );
  return (
    <DescriptionsItem label={m.workbook_detection()}>
      {image.detectionTally ? (
        <span className="flex flex-col">
          <span>{counts(image.detectionTally, image.detectionClasses)}</span>
          {image.detectionVersionId ? (
            <Text as="span" size="xs" type="tertiary">
              {m.evidence_version({
                id: identifierLabel(image.detectionVersionId),
              })}
            </Text>
          ) : null}
          {image.uncertainty?.lowConfidenceCount ? (
            <Text as="span" size="xs" type="warning">
              {uncertaintyNote(image.uncertainty)}
            </Text>
          ) : null}
        </span>
      ) : (
        (image.error ?? m.evidence_absent_unread())
      )}
    </DescriptionsItem>
  );
}
