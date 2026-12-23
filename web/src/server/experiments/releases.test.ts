import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import {
  ExperimentModelConflictError,
  ExperimentNotFoundError,
  ExperimentReleasedError,
  ReleaseWithoutRecordsError,
} from "../../domain/experiments/errors";
import { discardCancelledRuns } from "../annotation-runs/public";
import { storeAnnotation } from "../annotations/documents";
import { collectImages } from "../images/collection";
import { imageBlobKey } from "../images/keys";
import { markImageUnclear } from "../images/unclear";
import { blobExists } from "../infra/blobs/store";
import { database } from "../infra/db/client";
import {
  experimentResultReleaseImages,
  experimentResultReleases,
  images,
  users,
} from "../infra/db/schema";
import { createModel, setCurrentVersion } from "../models/registry";
import { experimentRecordsDetail } from "../queries/experiment-records-detail";
import {
  experimentReleases,
  frozenResult,
  releaseComparison,
  releaseSheetDetail,
} from "../queries/release-detail";
import { releaseRecords } from "../queries/release-records";
import { signInAs } from "../testing/auth";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observedTwice,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { trainedVersion } from "../testing/models";
import { ultralyticsWorker as worker } from "../testing/workers";
import { deleteExperiment, updateExperiment } from "./design";
import { archiveExperiment, unarchiveExperiment } from "./lifecycle";
import { recordManualReadings } from "./manual-readings";
import { unassignObservationImage } from "./observation-images";
import { createObservation, deleteObservation } from "./observations";
import { publishRelease } from "./releases";

const publish = (experiment: string, label: string, by?: string) =>
  publishRelease(
    { experiment, label, note: "" },
    releaseRecords,
    undefined,
    by,
  );

const tomorrow = () => new Date(Date.now() + 25 * 60 * 60 * 1000);

/** A release's result as every reader works it out: from the frozen records alone. */
async function frozen(experiment: string, release: string) {
  return (await frozenResult({ experiment, release }))!.records;
}

test("a release keeps saying what it said, whatever happens to the experiment afterwards", async () => {
  const { experiment, units, first, second, version } = await observedTwice(
    "Released and changed",
  );
  const author = (await signInAs("member")).user;
  const live = (await experimentRecordsDetail(experiment.id))!;
  const photo = live.images.find((image) => image.unit === units.get("A-1"))!;
  const reviewed = live.images.find(
    (image) => image.unit === units.get("A-2"),
  )!;
  const box = {
    id: "a",
    class: version.classes[0]!,
    bbox: { x: 1, y: 1, width: 5, height: 5 },
  };
  const review = (instances: (typeof box)[], head: string | null) =>
    storeAnnotation(
      { digest: reviewed.digest, modelId: version.modelId },
      instances,
      head,
      "reviewer",
      { kind: "save", complete: true },
    );
  const confirmed = await review([box], null);

  const release = await publish(experiment.id, "Submitted", author.id);
  expect(release).toMatchObject({
    experiment: experiment.id,
    version: 1,
    label: "Submitted",
    createdBy: author.name,
    effectiveVersionId: version.id,
  });
  const before = await frozen(experiment.id, release.id);
  // Box scores come along, unlike in other reads of a whole experiment.
  expect(before.images.find((image) => image.id === photo.id)).toEqual({
    ...photo,
    uncertainty: expect.objectContaining({ boxes: 4 }),
  });
  expect(before.manualReadings).toEqual(live.manualReadings);
  expect(before.images.find((image) => image.id === reviewed.id)).toMatchObject(
    {
      annotationRevisionId: confirmed.revisionId,
      annotationTally: { [box.class]: 1 },
    },
  );

  // Every kind of change a result could follow.
  await review([box, { ...box, id: "b" }], confirmed.revisionId);
  await recordManualReadings({
    experiment: experiment.id,
    observation: second.id,
    readings: [
      {
        unit: units.get("A-3")!,
        tally: Object.fromEntries(version.classes.map((name) => [name, 5])),
      },
    ],
  });
  await markImageUnclear({ digest: photo.digest });
  await archiveExperiment({ experiment: experiment.id });
  const archived = await publish(experiment.id, "Archived");
  await unarchiveExperiment({ experiment: experiment.id });
  await unassignObservationImage({
    experiment: experiment.id,
    observationImage: photo.id,
  });
  await assignImages(experiment.id, first.id, units, {
    "A-1": "released-and-changed-again",
  });

  expect(await frozen(experiment.id, release.id)).toEqual(before);
  expect(await experimentReleases(experiment.id)).toEqual([archived, release]);
  expect(archived).toMatchObject({ version: 2, createdBy: null });
  expect(
    (await frozen(experiment.id, archived.id)).experiment.archivedAt,
  ).not.toBeNull();

  const changes = await releaseComparison({
    experiment: experiment.id,
    before: release.id,
    after: null,
  });
  expect(
    Object.fromEntries(
      changes.cells.map((cell) => [
        `${cell.unit.code} ${cell.observation.observedOn}`,
        cell.kinds,
      ]),
    ),
  ).toMatchObject({
    "A-1 2026-08-08": ["count", "source", "photograph"],
    "A-2 2026-08-08": ["count"],
    "A-3 2026-08-15": ["count"],
  });
  expect(
    await releaseComparison({
      experiment: experiment.id,
      before: release.id,
      after: release.id,
    }),
  ).toEqual({
    rateKind: { before: "rate", after: "rate" },
    measurement: null,
    countsUnclear: null,
    modelVersion: null,
    treatments: [],
    cells: [],
  });

  // Its author's account can go. What they released stays.
  const db = await database();
  await db.delete(users).where(eq(users.id, author.id));
  expect((await experimentReleases(experiment.id))[1]).toEqual({
    ...release,
    createdBy: null,
  });
});

test("the photographs of a release outlive the experiment's use of them", async () => {
  const version = await trainedVersion("released-photographs");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Released photographs",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day.id, units, {
    "A-1": "kept-by-release",
  });
  const kept = await imageDigest("kept-by-release");
  await seedDetectionResult(
    { versionId: version.id, digest: kept },
    countedImageResult(version, kept, 3),
    worker,
  );
  const release = await publish(experiment.id, "With one photograph");
  await assignImages(experiment.id, day.id, units, { "A-2": "never-released" });
  const loose = await imageDigest("never-released");
  for (const image of (await experimentRecordsDetail(experiment.id))!.images)
    await unassignObservationImage({
      experiment: experiment.id,
      observationImage: image.id,
    });

  const collected = await collectImages(discardCancelledRuns, tomorrow());
  expect(collected).toContain(loose);
  expect(collected).not.toContain(kept);
  expect(await blobExists(imageBlobKey(kept))).toBe(true);
  const db = await database();
  expect(await db.$count(images, eq(images.id, kept))).toBe(1);

  // With every record gone, the release alone still holds the experiment and its model.
  await deleteObservation({ experiment: experiment.id, observation: day.id });
  await expect(deleteExperiment({ experiment: experiment.id })).rejects.toThrow(
    ExperimentReleasedError,
  );
  const other = await createModel({
    id: "after-a-release",
    name: "After a release",
    classes: ["germinated"],
  });
  const { id, modelId: _, pinnedVersionId: _pin, ...page } = experiment;
  const { archivedAt: _archived, createdAt: _created, ...settings } = page;
  await expect(
    updateExperiment({ ...settings, experiment: id, model: other.id }),
  ).rejects.toThrow(ExperimentModelConflictError);
  expect((await frozen(experiment.id, release.id)).images).toHaveLength(1);
});

test("a release is refused where there is nothing to release, and numbered within its experiment", async () => {
  const empty = await createExperiment({
    name: "Nothing recorded",
    inoculatedOn: INOCULATED,
  });
  await expect(publish(empty.id, "Empty")).rejects.toThrow(
    ReleaseWithoutRecordsError,
  );
  await expect(publish(randomUUID(), "Nowhere")).rejects.toThrow(
    ExperimentNotFoundError,
  );
  await expect(experimentReleases(randomUUID())).rejects.toThrow(
    ExperimentNotFoundError,
  );
  await deleteExperiment({ experiment: empty.id });

  const [one, two] = [
    await observedTwice("Numbered one"),
    await observedTwice("Numbered two"),
  ];
  const together = await Promise.all(
    ["a", "b", "c"].map((label) => publish(one.experiment.id, label)),
  );
  expect(together.map(({ version }) => version).sort()).toEqual([1, 2, 3]);
  const other = await publish(two.experiment.id, "a");
  expect(other.version).toBe(1);
  // A release answers only at its own experiment.
  expect(
    await frozenResult({ experiment: one.experiment.id, release: other.id }),
  ).toBeNull();
});

test("nothing rewrites or removes a release", async () => {
  const { experiment } = await observedTwice("Immutable release");
  const release = await publish(experiment.id, "Final");
  const db = await database();
  const immutable = {
    cause: { message: expect.stringContaining("immutable") },
  };
  const released = eq(experimentResultReleases.id, release.id);
  const kept = eq(experimentResultReleaseImages.releaseId, release.id);
  for (const write of [
    db
      .update(experimentResultReleases)
      .set({ label: "Finaler" })
      .where(released),
    db.delete(experimentResultReleases).where(released),
    db
      .update(experimentResultReleaseImages)
      .set({ annotationRevisionId: null })
      .where(kept),
    db.delete(experimentResultReleaseImages).where(kept),
  ])
    await expect(write.execute()).rejects.toMatchObject(immutable);
});

test("a release reads back a page at a time, under the settings it was made with", async () => {
  const { experiment, version } = await observedTwice("Read back");
  const release = await publish(experiment.id, "Read back");
  const { id, modelId: _, pinnedVersionId: _pin, ...page } = experiment;
  const { archivedAt: _archived, createdAt: _created, ...settings } = page;
  await updateExperiment({
    ...settings,
    experiment: id,
    measurement: {
      baselineMode: "fixed_count",
      numeratorClasses: [version.classes[0]!],
      defaultInitialCount: 50,
    },
  });
  await setCurrentVersion({ model: version.modelId, version: version.id });
  const ref = { experiment: experiment.id, release: release.id };
  const all = { treatment: null, page: 1, pageSize: 50 };
  const sheet = await releaseSheetDetail({ ...ref, ...all });
  expect(sheet.release).toEqual(release);
  expect(sheet.experiment.measurement).toEqual(experiment.measurement);
  expect(sheet.units).toMatchObject({ total: 5, pages: 1 });
  expect(sheet.summary.cells).toHaveLength(4);
  const [, b] = sheet.treatments;
  const last = await releaseSheetDetail({
    ...ref,
    treatment: b!.id,
    page: 2,
    pageSize: 1,
  });
  expect(last.units).toMatchObject({ total: 2, pages: 2 });
  expect(last.units.rows.map((row) => row.unit.code)).toEqual(["B-2"]);
});
