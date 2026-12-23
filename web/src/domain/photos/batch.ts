import { z } from "zod";

// What `seedbuddy photos sort` writes and `photos review` adds to; see packages/seedbuddy/README.md.
const shotSchema = z.object({
  path: z.string().min(1),
  suitable: z.boolean(),
  reason: z.string().nullable(),
});

const dishSchema = z
  .object({
    shots: z.tuple([shotSchema], shotSchema),
    decision: z
      .object({
        chosen: z.string(),
        // Null when the reviewer was unsure.
        suitable: z.boolean().nullable(),
        note: z.string(),
      })
      .nullish(),
  })
  .refine(
    ({ shots, decision }) =>
      !decision || shots.some((shot) => shot.path === decision.chosen),
  );

const recordSchema = z.object({
  dishes: z.array(dishSchema),
  skipped: z.array(z.object({ path: z.string().min(1) })),
});

/** The photograph a record settles on for one dish. */
export interface DishPhoto {
  filename: string;
  /** Position of the dish in the record. */
  order: number;
  unclear: boolean;
  /** Why it is unclear: the reviewer's note, or what the sorting found. */
  reason: string | null;
}

/** A folder of photographs sorted by dish. */
export interface PhotoBatch {
  dishes: readonly DishPhoto[];
  /** Other shots of the same dishes. */
  repeats: readonly string[];
  /** Photographs without a recognizable dish. */
  skipped: readonly string[];
}

/** The record is a JSON file among the photographs, `plates.json` unless renamed. */
export function isBatchRecord(filename: string): boolean {
  return filename.toLowerCase().endsWith(".json");
}

/** Null unless the text is a record of sorted photographs. */
export function readPhotoBatch(text: string): PhotoBatch | null {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return null;
  }
  const record = recordSchema.safeParse(content);
  if (!record.success) return null;
  const { dishes, skipped } = record.data;
  const settled = dishes.map(({ shots, decision }, order) => {
    const shot = decision
      ? shots.find(({ path }) => path === decision.chosen)!
      : shots[0];
    const unclear = (decision ? decision.suitable : shot.suitable) === false;
    return {
      path: shot.path,
      photo: {
        filename: basename(shot.path),
        order,
        unclear,
        reason: unclear ? decision?.note.trim() || shot.reason : null,
      },
    };
  });
  return {
    dishes: settled.map(({ photo }) => photo),
    repeats: dishes.flatMap(({ shots }, index) =>
      shots
        .filter(({ path }) => path !== settled[index]!.path)
        .map(({ path }) => basename(path)),
    ),
    skipped: skipped.map(({ path }) => basename(path)),
  };
}

// The record names files where they were sorted, on any platform. The files themselves arrive without a folder.
function basename(path: string): string {
  return path.split(/[\\/]/).at(-1)!;
}

// Some file systems store names decomposed or ignore case.
function sameFile(filename: string): string {
  return filename.normalize("NFC").toLowerCase();
}

/** Adds a record read later, which decides for the photographs both name. */
export function joinBatches(first: PhotoBatch, later: PhotoBatch): PhotoBatch {
  const decided = new Set(
    [
      ...later.dishes.map((photo) => photo.filename),
      ...later.repeats,
      ...later.skipped,
    ].map(sameFile),
  );
  const open = (filename: string) => !decided.has(sameFile(filename));
  return {
    dishes: [
      ...first.dishes.filter((photo) => open(photo.filename)),
      ...later.dishes,
    ].map((photo, order) => ({ ...photo, order })),
    repeats: [...first.repeats.filter(open), ...later.repeats],
    skipped: [...first.skipped.filter(open), ...later.skipped],
  };
}

export function dishPhotoNamed(
  batch: PhotoBatch,
  filename: string,
): DishPhoto | undefined {
  const name = sameFile(filename);
  return batch.dishes.find((photo) => sameFile(photo.filename) === name);
}

/** Splits files into those to use, in the order of their dishes, and those the record passed over. */
export function sortByBatch<File extends { name: string }>(
  batch: PhotoBatch,
  files: readonly File[],
): { used: File[]; passedOver: File[] } {
  const passed = new Set([...batch.repeats, ...batch.skipped].map(sameFile));
  const passedOver = files.filter((file) => passed.has(sameFile(file.name)));
  const order = (file: File) =>
    dishPhotoNamed(batch, file.name)?.order ?? batch.dishes.length;
  return {
    used: files
      .filter((file) => !passedOver.includes(file))
      .sort((left, right) => order(left) - order(right)),
    passedOver,
  };
}
