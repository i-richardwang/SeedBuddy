import { z } from "zod";

import type { Tally } from "../models/classes";
import { dayCountings, type Measurement, rateKindSchema } from "./measurement";
import type { ExperimentRecords } from "./read-model";
import { diffResults, type ExperimentResult } from "./result";
import { experimentIdSchema, experimentNameSchema } from "./schema";
import type { SummaryMeasure } from "./statistic";

/** What one version counted on photographs, by observation image. */
export interface VersionReadings {
  version: string;
  classes: readonly string[];
  read: ReadonlyMap<string, { tally: Tally; framingDigest: string }>;
}

/** Confirmed photographs keep their annotation, and those the version has not read keep their reading. */
export function readBy(
  records: ExperimentRecords,
  { version, classes, read }: VersionReadings,
): ExperimentRecords {
  return {
    ...records,
    images: records.images.map((image) => {
      const reading = read.get(image.id);
      return reading
        ? {
            ...image,
            detectionTally: reading.tally,
            detectionClasses: [...classes],
            detectionVersionId: version,
            framingDigest: reading.framingDigest,
          }
        : image;
    }),
  };
}

/** The classes the measurement needs and the version cannot find, so a photograph it reads gives nothing. */
export function missingClasses(
  measurement: Measurement,
  classes: readonly string[],
): string[] {
  const needed = dayCountings(measurement, { baselineDay: true }).flatMap(
    ({ answers }) => answers,
  );
  return [...new Set(needed)].filter((name) => !classes.includes(name));
}

const measureChangesSchema = z.strictObject({
  // Units on a day whose value changed, was lost, or appeared.
  changed: z.int().min(0),
  lost: z.int().min(0),
  gained: z.int().min(0),
  // The furthest any treatment's mean moves on one day. Null when no mean stands on both sides, which
  // is not the same as no change: see the means lost and gained.
  meanShift: z.number().min(0).nullable(),
  meansLost: z.int().min(0),
  meansGained: z.int().min(0),
});

export type MeasureChanges = z.infer<typeof measureChangesSchema>;

/** What reading an experiment with another version would change in its results. */
export const versionPreviewSchema = z.strictObject({
  rateKind: rateKindSchema,
  count: measureChangesSchema,
  rate: measureChangesSchema,
});

export type VersionPreview = z.infer<typeof versionPreviewSchema>;

/** One experiment that would move to a version were it the model's default. */
const followingExperimentSchema = z.strictObject({
  id: experimentIdSchema,
  name: experimentNameSchema,
  // Of the photographs whose reading comes from the default version, those the candidate has read.
  // It reads the others only once it is the default, so the preview leaves them as they are.
  coverage: z.strictObject({
    previewed: z.int().min(0),
    total: z.int().min(0),
  }),
  // Known from the version alone, before it has read anything.
  missingClasses: z.array(z.string()),
  // Null when the candidate has read none of them.
  preview: versionPreviewSchema.nullable(),
});

export type FollowingExperiment = z.infer<typeof followingExperimentSchema>;

export const versionImpactSchema = z.strictObject({
  followingExperiments: z.array(followingExperimentSchema),
  // Archived ones and those that keep to a version of their own.
  unaffectedExperimentsCount: z.int().min(0),
});

/** What making a version its model's default changes in the experiments that follow the default. */
export type VersionImpact = z.infer<typeof versionImpactSchema>;

function moved(from: number | null, to: number | null) {
  if (from === to) return null;
  return to === null ? "lost" : from === null ? "gained" : "changed";
}

/** `diffResults` in numbers short enough to decide by. */
export function versionPreview(
  current: ExperimentResult,
  candidate: ExperimentResult,
): VersionPreview {
  const diff = diffResults(current, candidate);
  const changes = (measure: SummaryMeasure): MeasureChanges => {
    const cells = { changed: 0, lost: 0, gained: 0 };
    for (const { before, after } of diff.cells) {
      // An excluded count is in no result, so it cannot be lost from one.
      const value = (state: typeof before) =>
        state.exclusion ? null : state[measure];
      const move = moved(value(before), value(after));
      if (move) cells[move]++;
    }
    const means = { changed: 0, lost: 0, gained: 0 };
    let furthest = 0;
    for (const { before, after } of diff.statistics) {
      const from = before[measure]?.mean ?? null;
      const to = after[measure]?.mean ?? null;
      const move = moved(from, to);
      if (move) means[move]++;
      if (from !== null && to !== null)
        furthest = Math.max(furthest, Math.abs(to - from));
    }
    const standing = current.summary.cells.filter((cell) => cell[measure]);
    return {
      ...cells,
      meanShift: standing.length > means.lost ? furthest : null,
      meansLost: means.lost,
      meansGained: means.gained,
    };
  };
  return {
    rateKind: diff.rateKind.before,
    count: changes("count"),
    rate: changes("rate"),
  };
}
