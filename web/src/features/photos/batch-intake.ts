import {
  clashingFiles,
  clashingPaths,
  dishPhotoNamed,
  isBatchRecord,
  joinBatches,
  type PhotoBatch,
  readPhotoBatch,
  sortByBatch,
} from "../../domain/photos/batch";
import type { PhotosOnHand } from "../upload/photos-on-hand";

/** Why the files of one drop were not taken. */
export type BatchRefusal =
  | { kind: "unreadable"; record: string }
  /** The record names photographs that all arrive under one filename. */
  | { kind: "clash"; record: string; paths: readonly string[] }
  /** Several files on hand could be one photograph of the record. */
  | { kind: "same_name"; files: readonly string[] };

export interface BatchIntakeState {
  batch: PhotoBatch | null;
  /** Files the batch left out. */
  passedOver: readonly string[];
  refusal: BatchRefusal | null;
  /** A record is being read, so nobody knows yet which photos to use. */
  reading: boolean;
}

export interface BatchIntake {
  subscribe: (listener: () => void) => () => void;
  state: () => BatchIntakeState;
  receive: (files: readonly File[]) => void;
  stop: () => void;
}

interface ReadRecord {
  name: string;
  batch: PhotoBatch | null;
}

async function readRecord(file: File): Promise<ReadRecord> {
  const text = await file.text().catch(() => "");
  return { name: file.name, batch: readPhotoBatch(text) };
}

/**
 * Takes in photographs together with the records that sort them. Reading a record takes a moment, so
 * drops are settled one at a time in the order they were made, each against what is then on hand, and
 * each entirely or not at all: photographs without their record would arrive with every repeat.
 */
export function createBatchIntake(
  onHand: Pick<PhotosOnHand, "photos" | "upload" | "remove">,
): BatchIntake {
  let state: BatchIntakeState = {
    batch: null,
    passedOver: [],
    refusal: null,
    reading: false,
  };
  // Drops made before the dialog closed belong to an earlier generation and are never settled.
  let generation = 0;
  let waiting = 0;
  let line = Promise.resolve();
  const listeners = new Set<() => void>();

  const set = (next: Partial<BatchIntakeState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };

  function settle(photos: readonly File[], records: readonly ReadRecord[]) {
    const refuse = (refusal: BatchRefusal) =>
      set({ refusal, reading: waiting > 0 });
    let { batch } = state;
    for (const { name, batch: read } of records) {
      if (!read) return refuse({ kind: "unreadable", record: name });
      batch = batch ? joinBatches(batch, read) : read;
      const paths = clashingPaths(batch);
      if (paths.length > 0)
        return refuse({ kind: "clash", record: name, paths });
    }
    if (!batch) {
      set({ refusal: null, reading: waiting > 0 });
      onHand.upload(photos);
      return;
    }
    const held = onHand
      .photos()
      .map(({ id, filename }) => ({ id, name: filename }));
    const files = clashingFiles(
      batch,
      [...held, ...photos].map(({ name }) => name),
    );
    if (files.length > 0) return refuse({ kind: "same_name", files });
    const before = sortByBatch(batch, held);
    const sorted = sortByBatch(batch, photos);
    const left = new Set([
      ...state.passedOver,
      ...[...before.passedOver, ...sorted.passedOver].map(({ name }) => name),
    ]);
    set({
      batch,
      // What an earlier record left out may be the photo a later one settles on.
      passedOver: [...left].filter((name) => !dishPhotoNamed(batch, name)),
      refusal: null,
      reading: waiting > 0,
    });
    for (const { id } of before.passedOver) onHand.remove(id);
    onHand.upload(sorted.used);
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    receive: (files) => {
      const photos = files.filter((file) => !isBatchRecord(file.name));
      const records = files.filter((file) => isBatchRecord(file.name));
      if (records.length === 0 && waiting === 0) {
        settle(photos, []);
        return;
      }
      const arrived = generation;
      const reading = Promise.all(records.map(readRecord));
      waiting += 1;
      set({ reading: true });
      line = line.then(async () => {
        const read = await reading;
        if (arrived !== generation) return;
        waiting -= 1;
        settle(photos, read);
      });
    },
    stop: () => {
      generation += 1;
      waiting = 0;
      if (state.reading) set({ reading: false });
    },
  };
}
