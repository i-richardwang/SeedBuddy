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
  /** Where it was sorted, as its record names it. */
  path: string;
  filename: string;
  /** Position of the dish in the record. */
  order: number;
  unclear: boolean;
  /** Why it is unclear: the reviewer's note, or what the sorting found. */
  reason: string | null;
}

/** Folders of photographs sorted by dish. Every photograph is known by its path, even where names repeat. */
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
      filename: basename(shot.path),
      order,
      unclear,
      reason: unclear ? decision?.note.trim() || shot.reason : null,
    };
  });
  return {
    dishes: settled,
    repeats: dishes.flatMap(({ shots }, index) =>
      shots
        .map(({ path }) => path)
        .filter((path) => path !== settled[index]!.path),
    ),
    skipped: skipped.map(({ path }) => path),
  };
}

// The record names files where they were sorted, on any platform.
function segments(path: string): string[] {
  return path.normalize("NFC").split(/[\\/]+/);
}

/** The name a photograph arrives under: uploads carry no folder. */
export function basename(path: string): string {
  return path.split(/[\\/]/).at(-1)!;
}

// Some file systems store names decomposed or ignore case.
function sameFile(filename: string): string {
  return filename.normalize("NFC").toLowerCase();
}

function pathsOf({ dishes, repeats, skipped }: PhotoBatch): string[] {
  return [...dishes.map(({ path }) => path), ...repeats, ...skipped];
}

/** Adds a record read later, which decides for the photographs both name. */
export function joinBatches(first: PhotoBatch, later: PhotoBatch): PhotoBatch {
  const place = (path: string) => segments(path).join("/");
  const decided = new Set(pathsOf(later).map(place));
  const open = (path: string) => !decided.has(place(path));
  return {
    dishes: [
      ...first.dishes.filter(({ path }) => open(path)),
      ...later.dishes,
    ].map((photo, order) => ({ ...photo, order })),
    repeats: [...first.repeats.filter(open), ...later.repeats],
    skipped: [...first.skipped.filter(open), ...later.skipped],
  };
}

/** Everything among `items` that shares its filename with another of them. */
function sharingName<Item>(
  items: readonly Item[],
  filename: (item: Item) => string,
): Item[] {
  const named = new Map<string, Item[]>();
  for (const item of items) {
    const name = sameFile(filename(item));
    named.set(name, [...(named.get(name) ?? []), item]);
  }
  return [...named.values()].filter((same) => same.length > 1).flat();
}

/**
 * Photographs of a batch that arrive under one name, by their folders as far as those tell them apart.
 * An upload could be any of them, so a batch that has some decides nothing.
 */
export function clashingPaths(batch: PhotoBatch): string[] {
  const paths = sharingName(pathsOf(batch), basename).map(segments);
  const [first = []] = paths;
  const differs = first.findIndex((folder, depth) =>
    paths.some((path) => path[depth] !== folder),
  );
  // Paths that are the same throughout keep their name.
  const shared = differs < 0 ? first.length - 1 : differs;
  return paths.map((path) => path.slice(shared).join("/"));
}

/** Files that share the name of a photograph in the batch, which could be any of them. */
export function clashingFiles(
  batch: PhotoBatch,
  filenames: readonly string[],
): string[] {
  const recorded = new Set(
    pathsOf(batch).map((path) => sameFile(basename(path))),
  );
  return sharingName(filenames, (name) => name).filter((name) =>
    recorded.has(sameFile(name)),
  );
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
  const passed = new Set(
    [...batch.repeats, ...batch.skipped].map((path) =>
      sameFile(basename(path)),
    ),
  );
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
