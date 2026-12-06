import { useCallback, useState } from "react";

import { onBenchOn } from "../../domain/experiments/culture-events";
import { pairInOrder, suggestUnit } from "../../domain/experiments/naming";
import {
  MAX_PLACED_PHOTOS_ASKED,
  type PhotoConflict,
  type PlacedPhoto,
  photoConflicts,
} from "../../domain/experiments/photos";
import type {
  PhotoSlot,
  PhotoSlots,
} from "../../domain/experiments/read-model";
import type {
  CalendarDay,
  PhotoSlotsRequest,
  UnitPhoto,
} from "../../domain/experiments/schema";
import type { InboxPhoto } from "../../domain/photos/read-model";
import { getPhotoSlots, getPlacedPhotos } from "../../functions/experiments";
import { getInboxPhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import { found } from "../../ui/found";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Select } from "../../ui/kit/Select";
import { Tag } from "../../ui/kit/Tag";
import { Tooltip } from "../../ui/kit/Tooltip";
import { InboxPicker } from "../photos/InboxPicker";
import { ImageDropZone } from "../upload/ImageDropZone";
import {
  type PhotoOnHand,
  type StoredOnHand,
  storedOnHand,
} from "../upload/photos-on-hand";
import {
  type PhotosOnHandView,
  usePhotosOnHand,
} from "../upload/usePhotosOnHand";

export interface PhotoPlacing {
  slots: PhotoSlots;
  inbox: InboxPhoto[];
}

export async function readPhotoPlacing(
  request: PhotoSlotsRequest,
): Promise<PhotoPlacing> {
  const [slots, inbox] = await Promise.all([
    getPhotoSlots({ data: request }),
    getInboxPhotos(),
  ]);
  return { slots: found(slots), inbox };
}

type PhotoUnit = Pick<PhotoSlot, "id" | "code">;

interface ObservationPhotos {
  onHand: PhotosOnHandView;
  inbox: InboxPhoto[];
  units: readonly PhotoUnit[];
  assigned: ReadonlySet<string>;
  conflicts: ReadonlyMap<number, PhotoConflict>;
  chosen: ReadonlyMap<number, string>;
  choose: (photo: number, unit: string | null) => void;
  fillInOrder: () => void;
  ready: UnitPhoto[];
  unmatched: number;
  vacant: number;
  checkFailed: boolean;
  recheck: () => void;
  pending: boolean;
}

export function useObservationPhotos({
  experiment,
  placing: { slots, inbox },
  day,
}: {
  experiment: string;
  placing: PhotoPlacing;
  day: CalendarDay;
}): ObservationPhotos {
  const units = slots.units.filter((unit) => onBenchOn(unit.leftOn, day));
  const assigned = new Set(slots.taken);
  const placed = usePlacedPhotos(experiment);
  const onHand = usePhotosOnHand({ onStored: placed.check });
  const [choices, setChoices] = useState<Record<number, string | null>>({});
  const vacantUnits = units.filter((unit) => !assigned.has(unit.id));
  const stored = storedOnHand(onHand.photos);
  const answered = placed.of(stored.map((photo) => photo.digest));
  const conflicts = photoConflicts(stored, answered.photos);
  const free = stored.filter((photo) => !conflicts.has(photo.id));
  const chosen = matchPhotos(free, choices, vacantUnits, units);
  const ready = free.flatMap((photo) => {
    const unit = chosen.get(photo.id);
    return unit
      ? [{ unit, digest: photo.digest, filename: photo.filename }]
      : [];
  });
  const unmatched = free.length - ready.length;

  return {
    onHand,
    inbox,
    units,
    assigned,
    conflicts,
    chosen,
    choose: (photo, unit) =>
      setChoices((current) => ({ ...current, [photo]: unit })),
    fillInOrder: () => {
      const claimed = new Set(chosen.values());
      const waiting = free.filter((photo) => !chosen.has(photo.id));
      const vacant = vacantUnits
        .filter((unit) => !claimed.has(unit.id))
        .map((unit) => unit.id);
      setChoices({
        ...choices,
        ...Object.fromEntries(pairInOrder(waiting, vacant)),
      });
    },
    ready,
    unmatched,
    vacant: vacantUnits.filter(
      (unit) => !ready.some((photo) => photo.unit === unit.id),
    ).length,
    checkFailed: answered.failed,
    recheck: answered.retry,
    pending:
      onHand.storing ||
      onHand.failed ||
      answered.checking ||
      answered.failed ||
      conflicts.size > 0,
  };
}

type PlacedAnswer = PlacedPhoto | null | "checking" | "failed";

/**
 * Checks which photo digests are already placed in the experiment.
 * Settled results are immutable: retries skip settled entries and failures only overwrite `"checking"`.
 */
function usePlacedPhotos(experiment: string) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, PlacedAnswer>>(
    () => new Map(),
  );
  const ask = useCallback(
    (digests: readonly string[]) => {
      const settle = (
        batch: readonly string[],
        answer: (digest: string, previous?: PlacedAnswer) => PlacedAnswer,
      ) =>
        setAnswers((previous) => {
          const next = new Map(previous);
          for (const digest of batch) {
            next.set(digest, answer(digest, previous.get(digest)));
          }
          return next;
        });
      settle(digests, (_, previous) =>
        previous === undefined || previous === "failed" ? "checking" : previous,
      );
      for (
        let start = 0;
        start < digests.length;
        start += MAX_PLACED_PHOTOS_ASKED
      ) {
        const batch = digests.slice(start, start + MAX_PLACED_PHOTOS_ASKED);
        getPlacedPhotos({ data: { experiment, digests: batch } }).then(
          (placed) => {
            const found = new Map(placed.map((photo) => [photo.digest, photo]));
            settle(batch, (digest) => found.get(digest) ?? null);
          },
          () =>
            settle(batch, (_, previous) =>
              previous === "checking" ? "failed" : previous!,
            ),
        );
      }
    },
    [experiment],
  );
  const of = (digests: readonly string[]) => {
    const failed = digests.filter((digest) => answers.get(digest) === "failed");
    return {
      photos: digests.flatMap((digest) => {
        const answer = answers.get(digest);
        return typeof answer === "object" && answer !== null ? [answer] : [];
      }),
      checking: digests.some((digest) => answers.get(digest) === "checking"),
      failed: failed.length > 0,
      retry: () => ask(failed),
    };
  };
  return { check: ask, of };
}

export function ObservationPhotosField({
  allowPartial = false,
  photos,
  disabled,
}: {
  allowPartial?: boolean;
  photos: ObservationPhotos;
  disabled: boolean;
}) {
  const { onHand, units, assigned, conflicts, chosen } = photos;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end empty:hidden">
        <InboxPicker inbox={photos.inbox} onHand={onHand} disabled={disabled} />
      </div>
      <ImageDropZone
        photos={onHand.photos}
        onUpload={onHand.upload}
        onRemove={onHand.remove}
        onRetry={onHand.retry}
        disabled={disabled}
        annotate={(photo) => {
          const conflict = conflicts.get(photo.id);
          if (conflict) return <ConflictTag conflict={conflict} />;
          return (
            <UnitChoice
              photo={photo}
              units={units}
              assigned={assigned}
              unavailable={
                new Set([
                  ...[...chosen]
                    .filter(([id]) => id !== photo.id)
                    .map(([, unit]) => unit),
                ])
              }
              value={chosen.get(photo.id) ?? null}
              disabled={disabled}
              onChange={(unit) => photos.choose(photo.id, unit)}
            />
          );
        }}
      />
      {photos.checkFailed ? (
        <Alert
          type="error"
          title={m.observation_photos_check_failed()}
          action={
            <Button size="small" disabled={disabled} onClick={photos.recheck}>
              {m.retry_action()}
            </Button>
          }
        />
      ) : photos.conflicts.size > 0 ? (
        <Alert
          type="warning"
          title={m.observation_photos_conflicting({
            count: photos.conflicts.size,
          })}
        />
      ) : photos.unmatched > 0 ? (
        <Alert
          type={allowPartial ? "info" : "warning"}
          title={
            allowPartial
              ? m.observation_photos_remaining({
                  count: photos.unmatched,
                  matched: photos.ready.length,
                })
              : m.observation_photos_choose_units({ count: photos.unmatched })
          }
          action={
            <Button
              size="small"
              disabled={disabled || photos.vacant <= 0}
              onClick={photos.fillInOrder}
            >
              {m.observation_photos_fill_in_order()}
            </Button>
          }
        />
      ) : null}
    </div>
  );
}

function matchPhotos(
  free: readonly StoredOnHand[],
  choices: Readonly<Record<number, string | null>>,
  vacantUnits: readonly PhotoUnit[],
  units: readonly PhotoUnit[],
): Map<number, string> {
  const claimed = new Set(free.flatMap((photo) => choices[photo.id] ?? []));
  const codes = vacantUnits.map((unit) => unit.code);
  const matched = new Map<number, string>();
  for (const photo of free) {
    if (photo.id in choices) {
      const unit = choices[photo.id];
      if (unit && units.some((item) => item.id === unit)) {
        matched.set(photo.id, unit);
      }
      continue;
    }
    const code = suggestUnit(photo.filename, codes);
    const unit = vacantUnits.find((item) => item.code === code);
    if (!unit || claimed.has(unit.id)) continue;
    claimed.add(unit.id);
    matched.set(photo.id, unit.id);
  }
  return matched;
}

function ConflictTag({ conflict }: { conflict: PhotoConflict }) {
  const detail =
    conflict.kind === "placed"
      ? m.observation_photos_placed({
          unit: conflict.placed.unit,
          day: formatDay(conflict.placed.observedOn),
        })
      : m.observation_photos_repeated({ file: conflict.filename });
  return (
    <Tooltip title={detail}>
      <Tag color="warning" size="small" className="shrink-0">
        {conflict.kind === "placed"
          ? m.observation_photos_already_used_short()
          : m.observation_photos_duplicate_short()}
      </Tag>
    </Tooltip>
  );
}

function UnitChoice({
  photo,
  units,
  assigned,
  unavailable,
  value,
  disabled,
  onChange,
}: {
  photo: PhotoOnHand;
  units: readonly PhotoUnit[];
  assigned: ReadonlySet<string>;
  unavailable: ReadonlySet<string>;
  value: string | null;
  disabled: boolean;
  onChange: (unit: string | null) => void;
}) {
  if (photo.state.status !== "stored") return null;
  return (
    <Select
      aria-label={m.observation_photos_unit_label({ file: photo.filename })}
      className="w-28 mobile:w-44"
      size="small"
      variant="filled"
      allowClear
      disabled={disabled}
      placeholder={m.observation_photos_unmatched()}
      options={units.map((unit) => ({
        label: assigned.has(unit.id)
          ? m.observation_replace_unit({ code: unit.code })
          : unit.code,
        value: unit.id,
        disabled: unavailable.has(unit.id),
      }))}
      value={value}
      onChange={onChange}
    />
  );
}
