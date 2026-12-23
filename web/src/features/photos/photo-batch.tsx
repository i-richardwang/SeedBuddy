import { useState } from "react";

import {
  type DishPhoto,
  dishPhotoNamed,
  isBatchRecord,
  joinBatches,
  type PhotoBatch,
  readPhotoBatch,
  sortByBatch,
} from "../../domain/photos/batch";
import { m } from "../../paraglide/messages";
import { Alert } from "../../ui/kit/Alert";
import { Tag } from "../../ui/kit/Tag";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatList } from "../../ui/lists";
import type { PhotosOnHandView } from "../upload/usePhotosOnHand";

interface PhotoBatchView {
  /** The photos on hand, whose uploads may include a record of the batch. */
  onHand: PhotosOnHandView;
  dishPhoto: (filename: string) => DishPhoto | undefined;
  notice: { unreadable: string } | BatchUse | null;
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
  const [batch, setBatch] = useState<PhotoBatch | null>(null);
  const [passedOver, setPassedOver] = useState<readonly string[]>([]);
  const [unreadable, setUnreadable] = useState<string | null>(null);

  const upload = async (files: File[]) => {
    const photos = files.filter((file) => !isBatchRecord(file.name));
    let current = batch;
    for (const record of files.filter((file) => isBatchRecord(file.name))) {
      const read = readPhotoBatch(await record.text());
      if (!read) {
        // Without its record the photos would arrive unsorted, repeats included.
        setUnreadable(record.name);
        return;
      }
      current = current ? joinBatches(current, read) : read;
    }
    setUnreadable(null);
    if (!current) {
      onHand.upload(photos);
      return;
    }
    setBatch(current);
    const held = sortByBatch(
      current,
      onHand.photos.map(({ id, filename }) => ({ id, name: filename })),
    );
    for (const { id } of held.passedOver) onHand.remove(id);
    const sorted = sortByBatch(current, photos);
    onHand.upload(sorted.used);
    const left = [...held.passedOver, ...sorted.passedOver];
    setPassedOver((previous) => [
      ...new Set([...previous, ...left.map(({ name }) => name)]),
    ]);
  };

  const skipped = passedOver.filter((name) => batch?.skipped.includes(name));
  const dishPhoto = (filename: string) =>
    batch ? dishPhotoNamed(batch, filename) : undefined;
  const present = new Set(
    onHand.photos.map((photo) => dishPhoto(photo.filename)),
  );
  const missing = (batch?.dishes ?? []).filter((dish) => !present.has(dish));
  return {
    onHand: { ...onHand, upload: (files) => void upload([...files]) },
    dishPhoto,
    notice: unreadable
      ? { unreadable }
      : batch && {
          used: batch.dishes.length - missing.length,
          missing: missing.map((dish) => dish.filename),
          repeats: passedOver.length - skipped.length,
          skipped,
        },
  };
}

export function PhotoBatchNotice({
  notice,
}: {
  notice: NonNullable<PhotoBatchView["notice"]>;
}) {
  if ("unreadable" in notice) {
    return (
      <Alert
        type="error"
        title={m.photo_batch_unreadable({ file: notice.unreadable })}
        description={m.photo_batch_unreadable_description()}
      />
    );
  }
  const { used, missing, repeats, skipped } = notice;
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
