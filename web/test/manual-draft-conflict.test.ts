import { expect, test } from "bun:test";

import { ManualReadingConflictError } from "../src/domain/experiments/errors";
import type { ManualEntryRow } from "../src/domain/experiments/read-model";
import {
  type ManualReadingDraft,
  manualReadingEntries,
  overtakenRows,
  reloadedDrafts,
  setWithdrawn,
} from "../src/features/experiments/manual-readings";
import { createObservation } from "../src/server/experiments/observations";
import {
  moveUnits,
  recordManualReadings,
} from "../src/server/experiments/public";
import { createModel } from "../src/server/models/public";
import { manualEntryDetail } from "../src/server/queries/public";
import {
  createExperiment,
  enterCounts,
  INOCULATED,
  recordsOf,
  unitsOf,
} from "../src/server/testing/experiments";

const CLASSES = ["germinated"];

test("withdrawing a count in the form never withdraws the one entered since, wherever its unit has moved", async () => {
  const model = await createModel({
    id: "draft-conflict",
    name: "Draft conflict",
    classes: CLASSES,
    area: "image",
  });
  const { id: experiment } = await createExperiment({
    model: model.id,
    name: "Moved while it was edited",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "A", replicates: 2 },
      { name: "B", replicates: 1 },
    ],
  });
  const { id: observation } = await createObservation({
    experiment,
    observedOn: INOCULATED,
    note: "",
  });
  const [a, b] = (await recordsOf(experiment)).treatments;
  const unit = (await unitsOf(experiment)).get("A-1")!;
  const enter = (germinated: number) =>
    enterCounts({
      experiment,
      observation,
      readings: [{ unit, tally: { germinated } }],
    });
  const open = async (treatment: string): Promise<ManualEntryRow[]> =>
    (await manualEntryDetail({ experiment, observation, treatment }))!;
  const rowOf = (rows: ManualEntryRow[]) =>
    rows.find((row) => row.unit.id === unit)!;
  const save = (drafts: ReadonlyMap<string, ManualReadingDraft>) =>
    recordManualReadings({
      experiment,
      observation,
      readings: manualReadingEntries(CLASSES, drafts).entries,
    });

  // One person withdraws the count they see, and has not saved yet.
  await enter(1);
  const seen = rowOf(await open(a!.id));
  const drafts = setWithdrawn(new Map(), seen, true);
  // Another moves the dish to the other treatment and counts it again.
  await moveUnits({ experiment, units: [unit], treatment: b!.id });
  await enter(9);
  // The first opens that treatment in the same form, and saves.
  const now = rowOf(await open(b!.id));
  expect(now.manual).toMatchObject({ tally: { germinated: 9 } });
  expect(now.manual!.revisionId).not.toBe(seen.manual!.revisionId);
  expect(overtakenRows(drafts, [now])).toEqual([now]);
  expect(manualReadingEntries(CLASSES, drafts).entries).toEqual([
    { unit, tally: null, expectedRevisionId: seen.manual!.revisionId },
  ]);
  await expect(save(drafts)).rejects.toThrow(ManualReadingConflictError);
  expect(rowOf(await open(b!.id)).manual).toEqual(now.manual);

  // Only once they have asked for the latest counts can they withdraw this one.
  const reloaded = reloadedDrafts(drafts, [now]);
  expect(reloaded.size).toBe(0);
  await save(setWithdrawn(reloaded, now, true));
  expect(rowOf(await open(b!.id)).manual).toBeNull();
});
