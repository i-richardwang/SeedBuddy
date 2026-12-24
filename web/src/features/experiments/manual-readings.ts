import type { ManualEntryRow } from "../../domain/experiments/read-model";
import type { ManualReadingEntry } from "../../domain/experiments/schema";
import type { Tally } from "../../domain/models/classes";

/** What someone has done to a unit's count in the form. A unit left alone has no draft. */
export interface ManualReadingDraft {
  /**
   * The count that was in view when the draft was started, null where there was none. The draft
   * replaces that count or nothing, whatever has been read since.
   */
  baseRevisionId: string | null;
  baseTally: Tally | null;
  /** The numbers typed, by class; null for a class that was emptied. */
  typed: Readonly<Record<string, number | null>>;
  /** Asks for the count to be withdrawn. What was typed is kept in case it stays after all. */
  withdrawn: boolean;
}

type Drafts = ReadonlyMap<string, ManualReadingDraft>;
type Row = Pick<ManualEntryRow, "unit" | "manual">;

/** The unit's draft, or a new one on the count in view. */
function draftOf(drafts: Drafts, { unit, manual }: Row): ManualReadingDraft {
  return (
    drafts.get(unit.id) ?? {
      baseRevisionId: manual?.revisionId ?? null,
      baseTally: manual?.tally ?? null,
      typed: {},
      withdrawn: false,
    }
  );
}

/** The number a draft gives for a class: the one typed, else that of the count it was started on. */
function draftNumber(
  name: string,
  { typed, withdrawn, baseTally }: ManualReadingDraft,
): number | null {
  if (withdrawn) return null;
  const value = typed[name];
  return value === undefined ? (baseTally?.[name] ?? null) : value;
}

/** The number the form shows for a class of a unit. */
export function shownNumber(
  drafts: Drafts,
  row: Row,
  name: string,
): number | null {
  return draftNumber(name, draftOf(drafts, row));
}

/** Whether there is a count for the unit's row to withdraw. */
export function canWithdraw(drafts: Drafts, row: Row): boolean {
  return draftOf(drafts, row).baseRevisionId !== null;
}

export function typeNumber(
  drafts: Drafts,
  row: Row,
  name: string,
  value: number | null,
): Drafts {
  const draft = draftOf(drafts, row);
  return new Map(drafts).set(row.unit.id, {
    ...draft,
    typed: { ...draft.typed, [name]: value },
    withdrawn: false,
  });
}

export function setWithdrawn(
  drafts: Drafts,
  row: Row,
  withdrawn: boolean,
): Drafts {
  return new Map(drafts).set(row.unit.id, {
    ...draftOf(drafts, row),
    withdrawn,
  });
}

/** The units whose count someone else has changed since the draft on it was started. */
export function overtakenRows<T extends Row>(
  drafts: Drafts,
  rows: readonly T[],
): T[] {
  return rows.filter(({ unit, manual }) => {
    const draft = drafts.get(unit.id);
    return draft && draft.baseRevisionId !== (manual?.revisionId ?? null);
  });
}

/**
 * The drafts once someone has asked for the latest counts. A unit counted by someone else since starts
 * over from what stands now, and one that is no longer listed has nothing to be entered for.
 */
export function reloadedDrafts(drafts: Drafts, rows: readonly Row[]): Drafts {
  const listed = new Set(rows.map(({ unit }) => unit.id));
  const overtaken = new Set(
    overtakenRows(drafts, rows).map(({ unit }) => unit.id),
  );
  return new Map(
    [...drafts].filter(([unit]) => listed.has(unit) && !overtaken.has(unit)),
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
): { entries: ManualReadingEntry[]; incomplete: string[] } {
  const entries: ManualReadingEntry[] = [];
  const incomplete: string[] = [];
  for (const [unit, draft] of drafts) {
    const { baseRevisionId, baseTally } = draft;
    const enter = (tally: Tally | null) =>
      entries.push({ unit, tally, expectedRevisionId: baseRevisionId });
    const withdraw = () => {
      if (baseRevisionId !== null) enter(null);
    };
    if (draft.withdrawn) {
      withdraw();
      continue;
    }
    const edited = classes.some(
      (name) => draftNumber(name, draft) !== (baseTally?.[name] ?? null),
    );
    if (!edited) continue;
    const filled = classes.flatMap((name): [string, number][] => {
      const value = draftNumber(name, draft);
      return value === null ? [] : [[name, value]];
    });
    if (filled.length === classes.length) {
      enter({ ...baseTally, ...Object.fromEntries(filled) });
    } else if (
      filled.length === 0 &&
      Object.keys(baseTally ?? {}).every((name) => classes.includes(name))
    ) {
      withdraw();
    } else {
      // Emptied, but the count also holds classes out of sight: only withdrawing it by name takes those.
      incomplete.push(unit);
    }
  }
  return { entries, incomplete };
}
