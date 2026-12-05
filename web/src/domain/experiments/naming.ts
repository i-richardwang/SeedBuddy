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

function compareFilenames(left: string, right: string): number {
  return filenameStem(left).localeCompare(filenameStem(right), "en", {
    numeric: true,
  });
}

export function pairInOrder<Id>(
  images: readonly { id: Id; filename: string }[],
  units: readonly string[],
): Map<Id, string> {
  const shot = [...images].sort((left, right) =>
    compareFilenames(left.filename, right.filename),
  );
  const pairs = new Map<Id, string>();
  shot.forEach((image, index) => {
    const unit = units[index];
    if (unit !== undefined) pairs.set(image.id, unit);
  });
  return pairs;
}
