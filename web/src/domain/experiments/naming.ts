import { imageFilenameSchema } from "../images/schema";

export function replicateCodes(
  treatment: string,
  replicates: number,
  taken: readonly string[],
): string[] {
  const used = new Set(taken.map((code) => code.toLowerCase()));
  const codes: string[] = [];
  for (let replicate = 1; codes.length < replicates; replicate += 1) {
    const code = `${treatment}-${replicate}`;
    if (used.has(code.toLowerCase())) continue;
    used.add(code.toLowerCase());
    codes.push(code);
  }
  return codes;
}

export function filenameStem(filename: string): string {
  const normalized = filename.normalize("NFC").trim();
  const dot = normalized.lastIndexOf(".");
  return (dot > 0 ? normalized.slice(0, dot) : normalized).trim();
}

function looseCode(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s._-]+/g, "-")
    .replace(/^-|-$/g, "");
}

// Prefer an exact code, then a suffix, then a prefix at a filename boundary.
export function suggestUnit(
  filename: string,
  codes: readonly string[],
): string | null {
  const stem = looseCode(filenameStem(filename));
  if (!stem) return null;
  const exact = codes.filter((code) => looseCode(code) === stem);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;
  const suffixed = codes.filter((code) => stem.endsWith(`-${looseCode(code)}`));
  if (suffixed.length) return suffixed.length === 1 ? suffixed[0]! : null;
  const prefixed = codes.filter((code) => {
    const prefix = looseCode(code);
    return stem.startsWith(`${prefix}-`) || stem.startsWith(`${prefix}(`);
  });
  return prefixed.length === 1 ? prefixed[0]! : null;
}

/** Names a photograph after the unit it was taken for, so that it finds the unit again from anywhere. */
export function unitPhotoFilename(code: string, filename: string): string {
  if (suggestUnit(filename, [code])) return filename;
  const named = imageFilenameSchema.safeParse(`${code} ${filename}`);
  return named.success ? named.data : filename;
}

function compareFilenames(left: string, right: string): number {
  return filenameStem(left).localeCompare(filenameStem(right), "en", {
    numeric: true,
  });
}

/**
 * Pairs photographs with units in shooting order. One with an `order`, the place of its dish in a sorted
 * batch, takes the unit at that place: a dish without its photograph leaves its unit blank rather than
 * moving every later photograph onto the wrong one. The others follow after the last of the `dishes`.
 */
export function pairInOrder<Id>(
  images: readonly { id: Id; filename: string; order?: number }[],
  units: readonly string[],
  dishes = 0,
): Map<Id, string> {
  const placed = ({ order = Number.MAX_SAFE_INTEGER }: { order?: number }) =>
    order;
  const shot = [...images].sort(
    (left, right) =>
      placed(left) - placed(right) ||
      compareFilenames(left.filename, right.filename),
  );
  const pairs = new Map<Id, string>();
  const taken = new Set<string>();
  let next = dishes;
  for (const { id, order } of shot) {
    const place = order ?? next;
    next = Math.max(next, place + 1);
    const unit = units[place];
    if (unit === undefined || taken.has(unit)) continue;
    taken.add(unit);
    pairs.set(id, unit);
  }
  return pairs;
}
