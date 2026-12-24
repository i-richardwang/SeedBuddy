import type { ManualEntryRow } from "../../domain/experiments/read-model";
import type {
  ManualReading,
  ManualReadingEntry,
} from "../../domain/experiments/schema";
import type { Tally } from "../../domain/models/classes";

/** What someone has done to a unit's count in the form. A unit left alone has no draft. */
export interface ManualReadingDraft {
  /** The numbers typed, by class; null for a class that was emptied. */
  typed: Readonly<Record<string, number | null>>;
  /** Asks for the count to be withdrawn. What was typed is kept in case it stays after all. */
  withdrawn: boolean;
}

type Drafts = ReadonlyMap<string, ManualReadingDraft>;

/** The number the form shows for a class: the one typed, else the one the unit's count gives. */
export function draftNumber(
  name: string,
  draft: ManualReadingDraft | undefined,
  held: ManualReading | null | undefined,
): number | null {
  if (draft?.withdrawn) return null;
  const typed = draft?.typed[name];
  return typed === undefined ? (held?.tally[name] ?? null) : typed;
}

export function typeNumber(
  drafts: Drafts,
  unit: string,
  name: string,
  value: number | null,
): Drafts {
  return new Map(drafts).set(unit, {
    typed: { ...drafts.get(unit)?.typed, [name]: value },
    withdrawn: false,
  });
}

export function setWithdrawn(
  drafts: Drafts,
  unit: string,
  withdrawn: boolean,
): Drafts {
  return new Map(drafts).set(unit, {
    typed: drafts.get(unit)?.typed ?? {},
    withdrawn,
  });
}

/**
 * The drafts once the counts are read again. A unit whose count someone else has changed starts over
 * from what stands now, so a draft made on the old count never lands on theirs.
 */
export function reloadedDrafts(
  drafts: Drafts,
  before: readonly ManualEntryRow[],
  after: readonly ManualEntryRow[],
): Drafts {
  const revisions = (rows: readonly ManualEntryRow[]) =>
    new Map(
      rows.map(({ unit, manual }) => [unit.id, manual?.revisionId ?? null]),
    );
  const seen = revisions(before);
  const standing = revisions(after);
  return new Map(
    [...drafts].filter(([unit]) => seen.get(unit) === standing.get(unit)),
  );
}

/**
 * What the drafts ask to be saved. A unit whose numbers read as they did is left alone, whatever its
 * count holds or lacks: the classes shown change with the measurement, and a count entered for other
 * classes is neither withdrawn nor in the way. Every entry names the count it replaces.
 */
export function manualReadingEntries(
  classes: readonly string[],
  drafts: Drafts,
  existing: ReadonlyMap<string, ManualReading>,
): { entries: ManualReadingEntry[]; incomplete: string[] } {
  const entries: ManualReadingEntry[] = [];
  const incomplete: string[] = [];
  for (const [unit, draft] of drafts) {
    const held = existing.get(unit);
    const withdraw = () => {
      if (held)
        entries.push({
          unit,
          tally: null,
          expectedRevisionId: held.revisionId,
        });
    };
    if (draft.withdrawn) {
      withdraw();
      continue;
    }
    const edited = classes.some(
      (name) => draftNumber(name, draft, held) !== (held?.tally[name] ?? null),
    );
    if (!edited) continue;
    const filled = classes.flatMap((name): [string, number][] => {
      const value = draftNumber(name, draft, held);
      return value === null ? [] : [[name, value]];
    });
    if (filled.length === classes.length) {
      const tally: Tally = { ...held?.tally, ...Object.fromEntries(filled) };
      entries.push({
        unit,
        tally,
        expectedRevisionId: held?.revisionId ?? null,
      });
    } else if (
      filled.length === 0 &&
      Object.keys(held?.tally ?? {}).every((name) => classes.includes(name))
    ) {
      withdraw();
    } else {
      // Emptied, but the count also holds classes out of sight: only withdrawing it by name takes those.
      incomplete.push(unit);
    }
  }
  return { entries, incomplete };
}
