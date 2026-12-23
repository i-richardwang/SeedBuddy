import type { ManualEntryRow } from "../../domain/experiments/read-model";
import type {
  ManualReading,
  ManualReadingEntry,
} from "../../domain/experiments/schema";
import { sameTally, type Tally } from "../../domain/models/classes";

export type ManualReadingDraft = Record<string, number | null>;

export function manualReadingDraft(
  classes: readonly string[],
  manual: ManualReading | null,
): ManualReadingDraft {
  return Object.fromEntries(
    classes.map((name) => [
      name,
      manual && Object.hasOwn(manual.tally, name) ? manual.tally[name] : null,
    ]),
  );
}

export function manualReadingDrafts(
  classes: readonly string[],
  rows: readonly ManualEntryRow[],
): Map<string, ManualReadingDraft> {
  return new Map(
    rows.map((row) => [row.unit.id, manualReadingDraft(classes, row.manual)]),
  );
}

/**
 * The drafts once the counts are read again. A unit someone else has changed starts over from what
 * stands now, whether or not it was being edited, so an old draft never overwrites the change.
 */
export function reloadedDrafts(
  classes: readonly string[],
  drafts: ReadonlyMap<string, ManualReadingDraft>,
  before: readonly ManualEntryRow[],
  after: readonly ManualEntryRow[],
): Map<string, ManualReadingDraft> {
  const seen = new Map(
    before.map(({ unit, manual }) => [unit.id, manual?.revisionId ?? null]),
  );
  const changed = after.filter(
    ({ unit, manual }) => seen.get(unit.id) !== (manual?.revisionId ?? null),
  );
  return new Map([...drafts, ...manualReadingDrafts(classes, changed)]);
}

/** Every entry names the count it replaces, so one that changed meanwhile is refused. */
export function manualReadingEntries(
  classes: readonly string[],
  drafts: ReadonlyMap<string, ManualReadingDraft>,
  existing: ReadonlyMap<string, ManualReading>,
): { entries: ManualReadingEntry[]; incomplete: string[] } {
  const entries: ManualReadingEntry[] = [];
  const incomplete: string[] = [];
  for (const [unit, draft] of drafts) {
    const filled = classes.filter((name) => draft[name] != null).length;
    const held = existing.get(unit);
    const expectedRevisionId = held?.revisionId ?? null;
    if (filled === 0) {
      if (held) entries.push({ unit, tally: null, expectedRevisionId });
    } else if (filled < classes.length) {
      incomplete.push(unit);
    } else {
      const tally: Tally = { ...held?.tally };
      for (const name of classes) tally[name] = draft[name]!;
      if (!held || !sameTally(held.tally, tally))
        entries.push({ unit, tally, expectedRevisionId });
    }
  }
  return { entries, incomplete };
}
