import { ListEnd } from "lucide-react";
import { useCallback, useState } from "react";

import { onBenchOn } from "../../domain/experiments/culture-events";
import { pairInOrder, suggestUnit } from "../../domain/experiments/naming";
import {
  MAX_PLACED_PHOTOS_ASKED,
  type PhotoConflict,
  type PlacedPhoto,
  photoConflicts,
} from "../../domain/experiments/photos";
import type { PhotoSlot } from "../../domain/experiments/read-model";
import type {
  CalendarDay,
  PhotoSlotsRequest,
  UnitPhoto,
} from "../../domain/experiments/schema";
import type { DishPhoto } from "../../domain/photos/batch";
import type { InboxPhoto } from "../../domain/photos/read-model";
import { getPhotoSlots, getPlacedPhotos } from "../../functions/experiments";
import { getInboxPhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import { found } from "../../ui/found";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { HelpTip } from "../../ui/kit/HelpTip";
import { PreviewThumb } from "../../ui/kit/PreviewThumb";
import { Select } from "../../ui/kit/Select";
import { Tag } from "../../ui/kit/Tag";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatList } from "../../ui/lists";
import { previewSrc } from "../../ui/viewport/picture";
import { PhotoSourceTabs } from "../photos/PhotoSourceTabs";
import {
  PhotoBatchNotice,
  UnclearPhotoTag,
  usePhotoBatch,
} from "../photos/photo-batch";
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
  slots: PhotoSlot[];
  inbox: InboxPhoto[];
  /** Inbox photos the dialog opens with. */
  picked?: InboxPhoto[];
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

interface ObservationPhotos {
  onHand: PhotosOnHandView;
  inbox: InboxPhoto[];
  batch: ReturnType<typeof usePhotoBatch>;
  units: readonly PhotoSlot[];
  conflicts: ReadonlyMap<number, PhotoConflict>;
  chosen: ReadonlyMap<number, PhotoSlot>;
  /** Units chosen for a photo or named by it, which no other photo can take. */
  claimed: ReadonlyMap<string, number>;
  choose: (photo: number, unit: string | null) => void;
  fillInOrder: () => void;
  /** Photos that received the next unit in order. */
  inOrder: ReadonlySet<number>;
  /** Units passed over in order, for want of a photo: by choice, or because their dish has none. */
  blank: readonly PhotoSlot[];
  leaveBlank: (unit: string) => void;
  clearBlank: () => void;
  /** Takes the units as they are now. A photo meant for a unit whose photo has changed needs its unit chosen again. */
  reload: (slots: PhotoSlot[]) => void;
  ready: UnitPhoto[];
  unmatched: number;
  vacant: number;
  checkFailed: boolean;
  recheck: () => void;
  pending: boolean;
}

export function useObservationPhotos({
  experiment,
  placing: { slots: opening, inbox, picked },
  day,
}: {
  experiment: string;
  placing: PhotoPlacing;
  day: CalendarDay;
}): ObservationPhotos {
  const [slots, setSlots] = useState(opening);
  const units = slots.filter((unit) => onBenchOn(unit.leftOn, day));
  const placed = usePlacedPhotos(experiment);
  const batch = usePhotoBatch(
    usePhotosOnHand({ initial: picked, onStored: placed.check }),
  );
  const { onHand } = batch;
  const [choices, setChoices] = useState<Record<number, string | null>>({});
  const [ordering, setOrdering] = useState(false);
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  // Dishes that need no unit while their photo is missing: placed before, or given up by hand.
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const vacantUnits = units.filter((unit) => unit.photo === null);
  const stored = storedOnHand(onHand.photos);
  const answered = placed.of(stored.map((photo) => photo.digest));
  const conflicts = photoConflicts(stored, answered.photos);
  const free = stored.filter((photo) => !conflicts.has(photo.id));
  const matched = matchPhotos(free, choices, vacantUnits, units);
  const claimed = new Map([...matched].map(([photo, unit]) => [unit, photo]));
  const queue = free.filter(
    (photo) => !(photo.id in choices) && !matched.has(photo.id),
  );
  // Every dish still without a unit keeps its place, whether or not its photo is here.
  const queued = new Set(
    queue.map(({ filename }) => batch.dishPhoto(filename)),
  );
  const seated = new Set(
    stored
      .filter(({ id }) => matched.has(id) || placedOn(conflicts.get(id), day))
      .map(({ filename }) => batch.dishPhoto(filename)),
  );
  const dishes = batch.dishes.filter(
    (dish) => queued.has(dish) || !(seated.has(dish) || settled.has(dish.path)),
  );
  const openUnits = vacantUnits.filter(
    (unit) => !claimed.has(unit.id) && !left.has(unit.id),
  );
  const ordered = ordering
    ? pairInOrder(
        queue.map((photo) => {
          const dish = batch.dishPhoto(photo.filename);
          return {
            ...photo,
            order: dish && dishes.indexOf(dish),
          };
        }),
        openUnits.map((unit) => unit.id),
        dishes.length,
      )
    : new Map<number, string>();
  const expected = new Set(
    onHand.photos
      .filter(({ id }) => choices[id] !== null)
      .map(({ filename }) => batch.dishPhoto(filename)),
  );
  const absent = dishes.flatMap((dish, place) => {
    const unit = openUnits[place];
    return unit && !expected.has(dish) ? [{ dish, unit: unit.id }] : [];
  });
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const chosen = new Map(
    [...matched, ...ordered].map(([photo, unit]) => [photo, byId.get(unit)!]),
  );
  const ready = free.flatMap((photo) => {
    const unit = chosen.get(photo.id);
    if (!unit) return [];
    const { digest, filename } = photo;
    const unclear = batch.dishPhoto(filename)?.unclear;
    return [
      {
        unit: unit.id,
        digest,
        filename,
        replaces: unit.photo,
        ...(unclear ? { unclear } : {}),
      },
    ];
  });
  const filled = new Set(ready.map((photo) => photo.unit));
  const open = vacantUnits.filter((unit) => !filled.has(unit.id));
  const passedOver = new Set([...left, ...absent.map(({ unit }) => unit)]);
  const blank = ordering ? open.filter((unit) => passedOver.has(unit.id)) : [];
  const settle = (dish: DishPhoto) =>
    setSettled((previous) => new Set([...previous, dish.path]));

  return {
    onHand: {
      ...onHand,
      remove: (id) => {
        // The dish has its unit already, so taking its photo off the list opens no gap.
        const photo = onHand.photos.find((item) => item.id === id);
        const dish = photo && batch.dishPhoto(photo.filename);
        if (dish && placedOn(conflicts.get(id), day)) settle(dish);
        onHand.remove(id);
      },
    },
    inbox,
    batch,
    units,
    conflicts,
    chosen,
    claimed,
    choose: (photo, unit) => {
      setChoices((current) => ({ ...current, [photo]: unit }));
      if (unit !== null) setLeft(without(left, unit));
    },
    fillInOrder: () => {
      setOrdering(true);
      // A photo whose unit was cleared takes one again.
      setChoices((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([, unit]) => unit !== null),
        ),
      );
    },
    inOrder: new Set(ordered.keys()),
    blank,
    leaveBlank: (unit) => setLeft(new Set([...left, unit])),
    clearBlank: () => {
      setLeft(new Set());
      for (const { dish } of absent) settle(dish);
    },
    reload: (latest) => {
      const now = new Map(latest.map(({ id, photo }) => [id, photo]));
      setSlots(latest);
      // Pairs stay as they are shown, so that nothing moves to another unit unseen.
      setOrdering(false);
      setChoices((current) => ({
        ...current,
        ...Object.fromEntries(
          [...chosen].map(([photo, unit]) => [
            photo,
            now.get(unit.id) === unit.photo ? unit.id : null,
          ]),
        ),
      }));
      placed.check(stored.map((photo) => photo.digest));
    },
    ready,
    unmatched: free.length - ready.length,
    vacant: open.length - blank.length,
    checkFailed: answered.failed,
    recheck: answered.retry,
    pending:
      onHand.storing ||
      onHand.failed ||
      answered.checking ||
      answered.failed ||
      conflicts.size > 0 ||
      batch.sameName.length > 0,
  };
}

function placedOn(
  conflict: PhotoConflict | undefined,
  day: CalendarDay,
): boolean {
  return conflict?.kind === "placed" && conflict.placed.observedOn === day;
}

function without(units: ReadonlySet<string>, unit: string) {
  return new Set([...units].filter((item) => item !== unit));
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
  day,
  disabled,
}: {
  allowPartial?: boolean;
  photos: ObservationPhotos;
  day: CalendarDay;
  disabled: boolean;
}) {
  const { batch, blank } = photos;
  return (
    <div className="flex flex-col gap-3">
      <PhotoSourceTabs
        label={m.photo_source()}
        onHand={photos.onHand}
        multiple
        batchRecords
        disabled={disabled}
        inbox={photos.inbox}
        annotate={(photo) => (
          <PhotoPlace
            photo={photo}
            photos={photos}
            day={day}
            disabled={disabled}
          />
        )}
      />
      <PhotoBatchNotice batch={batch} />
      {blank.length > 0 ? (
        <Alert
          type="info"
          title={m.observation_photos_left_blank({
            units: formatList(blank.map((unit) => unit.code)),
          })}
          action={
            <Button
              size="small"
              disabled={disabled}
              onClick={photos.clearBlank}
            >
              {m.observation_photos_use_blank()}
            </Button>
          }
        />
      ) : null}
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

/** Where a stored photo goes, with what helps to check it is the right dish. */
function PhotoPlace({
  photo,
  photos,
  day,
  disabled,
}: {
  photo: PhotoOnHand;
  photos: ObservationPhotos;
  day: CalendarDay;
  disabled: boolean;
}) {
  if (photo.state.status !== "stored") return null;
  const conflict = photos.conflicts.get(photo.id);
  if (conflict) return <ConflictTag conflict={conflict} />;
  const unit = photos.chosen.get(photo.id);
  const dish = photos.batch.dishPhoto(photo.filename);
  return (
    <>
      {dish?.unclear ? <UnclearPhotoTag reason={dish.reason} /> : null}
      {unit?.previous && unit.previous.observedOn < day ? (
        <PreviousPhoto
          unit={unit.code}
          digest={photo.state.digest}
          previous={unit.previous}
        />
      ) : null}
      {unit && photos.inOrder.has(photo.id) ? (
        <ActionIcon
          icon={ListEnd}
          size="small"
          disabled={disabled}
          title={m.observation_photos_leave_blank({ unit: unit.code })}
          onClick={() => photos.leaveBlank(unit.id)}
        />
      ) : null}
      <Select
        aria-label={m.observation_photos_unit_label({ file: photo.filename })}
        className="w-28 mobile:w-44"
        size="small"
        variant="filled"
        allowClear
        disabled={disabled}
        placeholder={m.observation_photos_unmatched()}
        options={photos.units.map((option) => ({
          label:
            option.photo === null
              ? option.code
              : m.observation_replace_unit({ code: option.code }),
          value: option.id,
          disabled: (photos.claimed.get(option.id) ?? photo.id) !== photo.id,
        }))}
        value={unit?.id ?? null}
        onChange={(next) => photos.choose(photo.id, next)}
      />
    </>
  );
}

/** The unit's last photo, enlarged next to the one about to join it. */
function PreviousPhoto({
  unit,
  digest,
  previous,
}: {
  unit: string;
  digest: string;
  previous: NonNullable<PhotoSlot["previous"]>;
}) {
  const label = m.observation_photos_previous({
    unit,
    day: formatDay(previous.observedOn),
  });
  return (
    <span className="max-mobile:hidden">
      <HelpTip
        title={
          <span className="flex gap-2">
            {[
              { digest: previous.digest, caption: label },
              { digest, caption: m.observation_photos_this_photo() },
            ].map((shown) => (
              <span key={shown.digest} className="flex w-36 flex-col gap-1">
                <img
                  alt=""
                  className="aspect-square w-full object-cover"
                  src={previewSrc(shown.digest)}
                />
                {shown.caption}
              </span>
            ))}
          </span>
        }
      >
        <PreviewThumb src={previewSrc(previous.digest)} alt={label} />
      </HelpTip>
    </span>
  );
}

function matchPhotos(
  free: readonly StoredOnHand[],
  choices: Readonly<Record<number, string | null>>,
  vacantUnits: readonly PhotoSlot[],
  units: readonly PhotoSlot[],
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
