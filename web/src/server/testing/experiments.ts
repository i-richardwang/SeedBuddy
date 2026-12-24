import { and, eq } from "drizzle-orm";

import { filenameStem } from "../../domain/experiments/naming";
import type { UnitDetail } from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  ManualReadingEntry,
  ManualReadingsRequest,
  ObservationImageAssignment,
  ObservationImageRef,
  UnitPhoto,
  UnitRef,
} from "../../domain/experiments/schema";
import {
  type ExperimentRequestInput,
  experimentRequestSchema,
} from "../../domain/experiments/schema";
import type { ModelVersion } from "../../domain/models/schema";
import { recordCultureEvents } from "../experiments/culture-events";
import { createExperiment as createExperimentRecord } from "../experiments/design";
import { recordManualReadings } from "../experiments/manual-readings";
import { assignObservationImages } from "../experiments/observation-images";
import { createObservation } from "../experiments/observations";
import { experimentDesign } from "../experiments/read-design";
import {
  atImageUnit,
  listManualReadings,
  listUnits,
} from "../experiments/records";
import { database, type Executor, snapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experimentUnits,
  imageDishes,
} from "../infra/db/schema";
import { readModel } from "../models/registry";
import { experimentRecords } from "../queries/experiment-records";
import { type UnitView, unitDetail } from "../queries/unit-detail";
import { countedImageResult, imageDigest, storeTexts } from "./images";
import { seedDetectionResult } from "./inference";
import { seedVersion, trainedVersion } from "./models";
import { ultralyticsWorker as worker } from "./workers";

/** An entry that may leave out what it replaces, for the helper to look up. */
type Unseen<Entry, Seen extends keyof Entry> = Omit<Entry, Seen> &
  Partial<Pick<Entry, Seen>>;

export type CountEntry = Unseen<ManualReadingEntry, "expectedRevisionId">;

/** Enters counts as someone who has just read those that stand. */
export async function enterCounts(
  {
    readings,
    ...day
  }: Omit<ManualReadingsRequest, "readings"> & { readings: CountEntry[] },
  executor?: Executor,
  recordedBy?: string,
) {
  const standing = await listManualReadings(
    day.experiment,
    executor ?? (await database()),
  );
  const seen = new Map(
    standing
      .filter(({ observation }) => observation === day.observation)
      .map(({ unit, revisionId }) => [unit, revisionId]),
  );
  return recordManualReadings(
    {
      ...day,
      readings: readings.map((entry) => ({
        expectedRevisionId: seen.get(entry.unit) ?? null,
        ...entry,
      })),
    },
    executor,
    recordedBy,
  );
}

/** Gives photographs to units as someone who has just seen those they hold. */
export async function placePhotos(
  {
    images,
    ...day
  }: Omit<ObservationImageAssignment, "images"> & {
    images: Unseen<UnitPhoto, "replaces">[];
  },
  executor?: Executor,
  owner?: string,
) {
  const held = await (executor ?? (await database()))
    .select({
      unit: experimentObservationImages.unitId,
      digest: experimentObservationImages.imageId,
    })
    .from(experimentObservationImages)
    .where(
      and(
        eq(experimentObservationImages.experimentId, day.experiment),
        eq(experimentObservationImages.observationId, day.observation),
      ),
    );
  const seen = new Map(held.map(({ unit, digest }) => [unit, digest]));
  return assignObservationImages(
    {
      ...day,
      images: images.map((photo) => ({
        replaces: seen.get(photo.unit) ?? null,
        ...photo,
      })),
    },
    executor,
    owner,
  );
}

interface ObservedExperiment {
  experiment: Experiment;
  observation: ExperimentObservation;
  digests: string[];
  images: ObservationImageRef[];
}

export interface ObservedImages extends ObservedExperiment {
  version: ModelVersion;
}

export async function observeImagesForModel(
  experimentName: string,
  contents: string[],
  modelId: string,
): Promise<ObservedExperiment> {
  const model = await readModel(modelId, await database());
  if (!model) throw new Error(`Unknown model: ${modelId}`);
  const experiment = await createExperimentRecord({
    model: modelId,
    name: experimentName,
    plantMaterial: "",
    explantType: "",
    baseMedium: "",
    notes: "",
    inoculatedOn: "2026-08-01",
    countsUnclear: false,
    treatments: [
      { name: "Test", factor: null, note: "", replicates: contents.length },
    ],
  });
  const units = await listUnits(experiment.id, await database());
  const byCode = new Map(
    contents.map((content, index) => [
      content,
      units.find((unit) => unit.code === `Test-${index + 1}`)!.id,
    ]),
  );
  const digests = await storeTexts(contents);
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await placePhotos({
    experiment: experiment.id,
    observation: observation.id,
    images: contents.map((content, index) => ({
      unit: byCode.get(content)!,
      digest: digests[index]!,
      filename: `${content}.jpg`,
    })),
  });
  const cells = await listExperimentObservationImages(experiment.id);
  return {
    experiment,
    observation,
    digests,
    images: contents.map((content) => ({
      experiment: experiment.id,
      observationImage: cells.get(byCode.get(content)!)!,
    })),
  };
}

export async function observeImages(
  experimentName: string,
  contents: string[],
  version?: ModelVersion,
): Promise<ObservedImages> {
  const selectedVersion = version ?? (await seedVersion());
  const observed = await observeImagesForModel(
    experimentName,
    contents,
    selectedVersion.modelId,
  );
  return { ...observed, version: selectedVersion };
}

async function listExperimentObservationImages(
  experimentId: string,
): Promise<Map<string, string>> {
  const rows = await (
    await database()
  )
    .select({
      unitId: experimentObservationImages.unitId,
      id: experimentObservationImages.id,
    })
    .from(experimentObservationImages)
    .where(eq(experimentObservationImages.experimentId, experimentId));
  return new Map(rows.map((row) => [row.unitId, row.id]));
}

/** What is recorded now, whatever an archived experiment kept. */
export async function recordsOf(experiment: string) {
  return snapshot(async (db) => {
    const design = await experimentDesign(experiment, db);
    if (!design) throw new Error(`missing experiment ${experiment}`);
    return experimentRecords(design, db);
  });
}

/** Keep missing digest mappings visible alongside the dish of the unit holding each photo. */
export function placedDishes(db: Executor) {
  return db
    .select({
      experiment: experimentObservationImages.experimentId,
      digest: experimentObservationImages.imageId,
      shown: imageDishes.dishId,
      unit: experimentUnits.dishId,
    })
    .from(experimentObservationImages)
    .innerJoin(experimentUnits, atImageUnit())
    .leftJoin(
      imageDishes,
      eq(imageDishes.imageId, experimentObservationImages.imageId),
    );
}

export async function listObservationImageRefs(experiment: string) {
  const { images } = await recordsOf(experiment);
  return new Map(
    images.map((image) => [
      filenameStem(image.filename),
      { experiment, observationImage: image.id },
    ]),
  );
}

export const INOCULATED = "2026-08-01";

export async function createExperiment(
  value: Omit<ExperimentRequestInput, "treatments" | "model"> &
    Partial<Pick<ExperimentRequestInput, "treatments" | "model">>,
): Promise<Experiment> {
  return createExperimentRecord(
    experimentRequestSchema.parse({
      model: "seed-detector",
      treatments: [{ name: "A", replicates: 1 }],
      ...value,
    }),
  );
}

export async function unitsOf(
  experiment: string,
): Promise<Map<string, string>> {
  const units = await listUnits(experiment, await database());
  return new Map(units.map((unit) => [unit.code, unit.id]));
}

export async function assignImages(
  experiment: string,
  observation: string,
  units: Map<string, string>,
  contents: Record<string, string>,
) {
  const entries = Object.entries(contents);
  const digests = await storeTexts(entries.map(([, content]) => content));
  return placePhotos({
    experiment,
    observation,
    images: entries.map(([code], index) => ({
      unit: units.get(code)!,
      digest: digests[index]!,
      filename: `${code}.jpg`,
    })),
  });
}

export async function observedTwice(name: string) {
  const version = await trainedVersion(
    `observed-${name.toLowerCase().replaceAll(" ", "-")}`,
  );
  const experiment = await createExperiment({
    model: version.modelId,
    name,
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "A", replicates: 3 },
      { name: "B", replicates: 2 },
    ],
  });
  const units = await unitsOf(experiment.id);
  const first = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const second = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await assignImages(experiment.id, first.id, units, {
    "A-1": `${name}-a1`,
    "A-2": `${name}-a2`,
    "B-1": `${name}-b1`,
  });
  const read = await imageDigest(`${name}-a1`);
  await seedDetectionResult(
    { versionId: version.id, digest: read },
    countedImageResult(version, read, 4),
    worker,
  );
  await recordCultureEvents({
    experiment: experiment.id,
    units: [units.get("B-2")!],
    observation: first.id,
    type: "discarded",
  });
  await enterCounts({
    experiment: experiment.id,
    observation: second.id,
    readings: [
      {
        unit: units.get("A-3")!,
        tally: Object.fromEntries(version.classes.map((name) => [name, 2])),
      },
    ],
  });
  return { experiment, units, first, second, version };
}

export async function unitSeries(
  ref: UnitRef,
  view: UnitView = {},
): Promise<UnitDetail | null> {
  const read = await snapshot((db) => unitDetail(ref, view, db));
  if (read && "instead" in read) {
    throw new Error(`The workbench shows ${ref.unit} another way`);
  }
  return read;
}
