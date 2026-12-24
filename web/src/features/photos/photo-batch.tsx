import { useEffect, useState, useSyncExternalStore } from "react";

import {
  basename,
  clashingFiles,
  type DishPhoto,
  dishPhotoNamed,
} from "../../domain/photos/batch";
import { m } from "../../paraglide/messages";
import { Alert } from "../../ui/kit/Alert";
import { Tag } from "../../ui/kit/Tag";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatList } from "../../ui/lists";
import type { PhotosOnHandView } from "../upload/usePhotosOnHand";
import { type BatchRefusal, createBatchIntake } from "./batch-intake";

interface PhotoBatchView {
  /** The photos on hand, whose uploads may include a record of the batch. Storing while one is read. */
  onHand: PhotosOnHandView;
  /** The dishes of the batch in order, with the photo it settled on for each. */
  dishes: readonly DishPhoto[];
  dishPhoto: (filename: string) => DishPhoto | undefined;
  /** Photos on hand of which only one can be the photo of that name in the batch. */
  sameName: readonly string[];
  refusal: BatchRefusal | null;
  use: BatchUse | null;
}

interface BatchUse {
  used: number;
  /** Photos the record settled on that are not on hand. */
  missing: string[];
  /** Photos left out: other shots of a dish, and those showing none. */
  repeats: number;
  skipped: string[];
}

/** Lets a seedbuddy record choose and order the photos uploaded with it, before it or after it. */
export function usePhotoBatch(onHand: PhotosOnHandView): PhotoBatchView {
  const [intake] = useState(() =>
    createBatchIntake({
      photos: onHand.latest,
      upload: onHand.upload,
      remove: onHand.remove,
    }),
  );
  useEffect(() => intake.stop, [intake]);
  const { batch, passedOver, refusal, reading } = useSyncExternalStore(
    intake.subscribe,
    intake.state,
    intake.state,
  );

  const withoutDish = new Set(batch?.skipped.map(basename));
  const skipped = passedOver.filter((name) => withoutDish.has(name));
  const dishPhoto = (filename: string) =>
    batch ? dishPhotoNamed(batch, filename) : undefined;
  const present = new Set(
    onHand.photos.map((photo) => dishPhoto(photo.filename)),
  );
  const missing = (batch?.dishes ?? []).filter((dish) => !present.has(dish));
  return {
    onHand: {
      ...onHand,
      upload: intake.receive,
      storing: onHand.storing || reading,
    },
    dishes: batch?.dishes ?? [],
    dishPhoto,
    sameName: batch
      ? clashingFiles(
          batch,
          onHand.photos.map(({ filename }) => filename),
        )
      : [],
    refusal,
    use: batch && {
      used: batch.dishes.length - missing.length,
      missing: missing.map((dish) => dish.filename),
      repeats: passedOver.length - skipped.length,
      skipped,
    },
  };
}

export function PhotoBatchNotice({
  batch: { sameName, refusal, use },
}: {
  batch: PhotoBatchView;
}) {
  return (
    <>
      {sameName.length > 0 ? (
        <Alert
          type="error"
          title={m.photo_batch_same_name({ files: formatList(sameName) })}
          description={m.photo_batch_same_name_held()}
        />
      ) : null}
      {refusal ? (
        <BatchRefusalAlert refusal={refusal} />
      ) : use ? (
        <BatchUseAlert use={use} />
      ) : null}
    </>
  );
}

function BatchRefusalAlert({ refusal }: { refusal: BatchRefusal }) {
  switch (refusal.kind) {
    case "unreadable":
      return (
        <Alert
          type="error"
          title={m.photo_batch_unreadable({ file: refusal.record })}
          description={m.photo_batch_unreadable_description()}
        />
      );
    case "clash":
      return (
        <Alert
          type="error"
          title={m.photo_batch_clash({ file: refusal.record })}
          description={m.photo_batch_clash_description()}
          detail={refusal.paths.join("\n")}
        />
      );
    case "same_name":
      return (
        <Alert
          type="error"
          title={m.photo_batch_same_name({ files: formatList(refusal.files) })}
          description={m.photo_batch_same_name_refused()}
        />
      );
  }
}

function BatchUseAlert({
  use: { used, missing, repeats, skipped },
}: {
  use: BatchUse;
}) {
  const facts = [
    missing.length > 0 && m.photo_batch_missing({ count: missing.length }),
    repeats > 0 && m.photo_batch_repeats({ count: repeats }),
    skipped.length > 0 && m.photo_batch_skipped({ files: formatList(skipped) }),
  ].filter((fact) => fact !== false);
  return (
    <Alert
      type={missing.length > 0 ? "warning" : "info"}
      title={m.photo_batch_used({ count: used })}
      description={
        facts.length > 0
          ? facts.map((fact) => (
              <span key={fact} className="block">
                {fact}
              </span>
            ))
          : undefined
      }
      detail={missing.length > 0 ? missing.join("\n") : undefined}
    />
  );
}

// The reasons `seedbuddy photos sort` writes. A reviewer's note is shown as it is.
const REASONS: Readonly<Record<string, () => string>> = {
  "seeds are out of focus": m.photo_batch_out_of_focus,
  "paper covered by droplets": m.photo_batch_droplets,
};

/** Says that a photo will be marked unclear, and why. */
export function UnclearPhotoTag({ reason }: { reason: string | null }) {
  const label = reason && (REASONS[reason]?.() ?? reason);
  return (
    <Tooltip title={m.photo_batch_unclear()}>
      <Tag color="warning" size="small" className="shrink-0">
        <span className="max-w-24 truncate">{label ?? m.unclear_label()}</span>
      </Tag>
    </Tooltip>
  );
}
