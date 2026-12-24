import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import {
  ExperimentModelConflictError,
  ExperimentNotFoundError,
  ExperimentReleasedError,
  ReleaseWithoutRecordsError,
} from "../../domain/experiments/errors";
import { isSameResult } from "../../domain/experiments/result";
import type { Experiment } from "../../domain/experiments/schema";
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
import {
  createModel,
  setCurrentVersion,
  setModelSettings,
} from "../models/registry";
import {
  experimentReleases,
  readResult,
  releaseSheetDetail,
  resultComparison,
  treatmentEvidence,
} from "../queries/public";
import { signInAs } from "../testing/auth";
import {
  assignImages,
  createExperiment,
  enterCounts,
  INOCULATED,
  observedTwice,
  recordsOf,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { trainedVersion } from "../testing/models";
import { ultralyticsWorker as worker } from "../testing/workers";
import { deleteExperiment, updateExperiment } from "./design";
import { archiveExperiment, unarchiveExperiment } from "./lifecycle";
import { unassignObservationImage } from "./observation-images";
import {
  createObservation,
  deleteObservation,
  updateObservation,
} from "./observations";
import { publishRelease } from "./releases";

const publish = (experiment: string, label: string, by?: string) =>
  publishRelease({ experiment, label, note: "" }, undefined, by);

/** The experiment's settings, to change some of them. */
function settingsOf({
  id,
  modelId: _,
  pinnedVersionId: _pin,
  archivedAt: _archived,
  createdAt: _created,
  ...settings
}: Experiment) {
  return { ...settings, experiment: id };
}

const tomorrow = () => new Date(Date.now() + 25 * 60 * 60 * 1000);

async function kept(experiment: string, release: string) {
  return (await readResult(experiment, { releaseId: release }))!.result;
}

async function now(experiment: string) {
  return (await readResult(experiment, "live"))!;
}

test("a release keeps saying what it said, whatever happens to the experiment afterwards", async () => {
  const { experiment, units, first, second, version } = await observedTwice(
    "Released and changed",
  );
  const author = (await signInAs("member")).user;
  const { images } = await recordsOf(experiment.id);
  const photo = images.find((image) => image.unit === units.get("A-1"))!;
  const reviewed = images.find((image) => image.unit === units.get("A-2"))!;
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
    kind: "published",
    label: "Submitted",
    createdBy: author.name,
    effectiveVersionId: version.id,
  });
  const before = await kept(experiment.id, release.id);
  const cellOf = (unit: string, at: number) =>
    before.rows.find((row) => row.unit.id === units.get(unit))!.cells[at]!;
  // Box scores come along, unlike in other reads of a whole experiment.
  expect(cellOf("A-1", 0).image).toMatchObject({
    id: photo.id,
    uncertainty: { boxes: 4 },
  });
  expect(cellOf("A-2", 0)).toMatchObject({
    image: { annotationRevisionId: confirmed.revisionId },
    reading: { count: 1, source: "review" },
  });
  expect(cellOf("A-3", 1).manual).toMatchObject({ number: 1 });
  // Nothing has changed since, so the two results are the same.
  const unchanged = await resultComparison({
    experiment: experiment.id,
    before: release.id,
    after: null,
  });
  expect(isSameResult(unchanged)).toBe(true);

  // Every kind of change a result could follow.
  await review([box, { ...box, id: "b" }], confirmed.revisionId);
  await enterCounts({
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
  const { name: _name, ...rest } = settingsOf(experiment);
  await updateExperiment({ ...rest, name: "Renamed since" });
  await updateObservation({
    experiment: experiment.id,
    observation: second.id,
    observedOn: "2026-08-16",
    note: "",
  });
  await unassignObservationImage({
    experiment: experiment.id,
    observationImage: photo.id,
  });
  await assignImages(experiment.id, first.id, units, {
    "A-1": "released-and-changed-again",
  });
  expect(await kept(experiment.id, release.id)).toEqual(before);

  const changes = await resultComparison({
    experiment: experiment.id,
    before: release.id,
    after: null,
  });
  expect(isSameResult(changes)).toBe(false);
  expect(
    changes.conditions.map(({ field, before, after }) => [
      field,
      before,
      after,
    ]),
  ).toEqual([
    ["experiment_name", "Released and changed", "Renamed since"],
    ["observation_date", "2026-08-15", "2026-08-16"],
  ]);
  expect(
    Object.fromEntries(
      changes.cells.map((cell) => [
        `${cell.unit.code} ${cell.observation.observedOn}`,
        cell.kinds,
      ]),
    ),
  ).toMatchObject({
    "A-1 2026-08-08": expect.arrayContaining(["count", "photograph"]),
    "A-2 2026-08-08": expect.arrayContaining(["count", "annotation"]),
    "A-3 2026-08-16": expect.arrayContaining(["count", "manual"]),
  });
  const same = await resultComparison({
    experiment: experiment.id,
    before: release.id,
    after: release.id,
  });
  expect(isSameResult(same)).toBe(true);

  // Its author's account can go. What they released stays as it was, their name included.
  const db = await database();
  await db.delete(users).where(eq(users.id, author.id));
  expect(await experimentReleases(experiment.id)).toEqual([release]);
});

test("archiving keeps the result as a release, and the experiment reads it until reopened", async () => {
  const { experiment, units, first, version } = await observedTwice(
    "Archived as released",
  );
  const author = (await signInAs("member")).user;
  const ref = { experiment: experiment.id };
  const published = await publish(experiment.id, "Before archiving");
  const active = await now(experiment.id);
  expect(active.release).toBeNull();
  await archiveExperiment(ref, undefined, author.id);

  const archived = await now(experiment.id);
  expect(archived.release).toMatchObject({
    version: 2,
    kind: "archived",
    createdBy: author.name,
    effectiveVersionId: version.id,
  });
  expect(archived.result.rows.map(({ cells }) => cells.length)).toEqual(
    active.result.rows.map(({ cells }) => cells.length),
  );
  expect(archived.result.summary).toEqual(active.result.summary);
  expect(archived.result.design.experiment.archivedAt).not.toBeNull();

  // A photograph is shared, so it can be read and judged again while the experiment is archived.
  const photo = (await recordsOf(experiment.id)).images.find(
    (image) => image.unit === units.get("A-1"),
  )!;
  await storeAnnotation(
    { digest: photo.digest, modelId: version.modelId },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  await markImageUnclear({ digest: photo.digest });
  expect(await now(experiment.id)).toEqual(archived);

  // Publishing it again keeps what it reads, not what its photographs have become.
  const again = await publish(experiment.id, "Of the archived result");
  expect(again).toMatchObject({ version: 3, kind: "published" });
  expect(await kept(experiment.id, again.id)).toEqual(archived.result);
  const db = await database();
  const evidenceOf = (release: string) =>
    db
      .select({
        image: experimentResultReleaseImages.imageId,
        revision: experimentResultReleaseImages.annotationRevisionId,
        detection: experimentResultReleaseImages.detection,
        unclear: experimentResultReleaseImages.unclear,
      })
      .from(experimentResultReleaseImages)
      .where(eq(experimentResultReleaseImages.releaseId, release))
      .orderBy(experimentResultReleaseImages.imageId);
  expect(await evidenceOf(again.id)).toEqual(
    await evidenceOf(archived.release!.id),
  );
  expect(await evidenceOf(again.id)).toHaveLength(3);

  // The number and the units behind it come from the same release.
  const treatment = archived.result.design.treatments[0]!.id;
  const evidence = (await treatmentEvidence({
    ...ref,
    release: null,
    treatment,
    observation: first.id,
  }))!;
  expect(evidence.release).toEqual(archived.release);
  expect(
    evidence.units.find(({ unit }) => unit.code === "A-1")!.cell.reading,
  ).toEqual({ count: 4, source: "detection" });

  await unarchiveExperiment(ref);
  const reopened = await now(experiment.id);
  expect(reopened.release).toBeNull();
  expect(
    reopened.result.rows.find(({ unit }) => unit.code === "A-1")!.cells[0],
  ).toMatchObject({ exclusion: { reason: "unclear" }, reading: { count: 0 } });
  expect(await experimentReleases(experiment.id)).toEqual([
    again,
    archived.release!,
    published,
  ]);
});

test("an experiment without records is only put away, and can still be deleted", async () => {
  const empty = await createExperiment({
    name: "Archived empty",
    inoculatedOn: INOCULATED,
  });
  const ref = { experiment: empty.id };
  await archiveExperiment(ref);
  expect((await now(empty.id)).release).toBeNull();
  expect(await experimentReleases(empty.id)).toEqual([]);
  await expect(publish(empty.id, "Nothing")).rejects.toThrow(
    ReleaseWithoutRecordsError,
  );
  await unarchiveExperiment(ref);
  await deleteExperiment(ref);
  expect(await readResult(empty.id, "live")).toBeNull();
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
  const digest = await imageDigest("kept-by-release");
  await seedDetectionResult(
    { versionId: version.id, digest },
    countedImageResult(version, digest, 3),
    worker,
  );
  const release = await publish(experiment.id, "With one photograph");
  await assignImages(experiment.id, day.id, units, { "A-2": "never-released" });
  const loose = await imageDigest("never-released");
  for (const image of (await recordsOf(experiment.id)).images)
    await unassignObservationImage({
      experiment: experiment.id,
      observationImage: image.id,
    });

  const collected = await collectImages(discardCancelledRuns, tomorrow());
  expect(collected).toContain(loose);
  expect(collected).not.toContain(digest);
  expect(await blobExists(imageBlobKey(digest))).toBe(true);
  const db = await database();
  expect(await db.$count(images, eq(images.id, digest))).toBe(1);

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
  await expect(
    updateExperiment({ ...settingsOf(experiment), model: other.id }),
  ).rejects.toThrow(ExperimentModelConflictError);
  const { rows } = await kept(experiment.id, release.id);
  expect(
    rows.flatMap(({ cells }) => cells.flatMap(({ image }) => image ?? [])),
  ).toMatchObject([{ digest }]);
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
    await readResult(one.experiment.id, { releaseId: other.id }),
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
  const evidence = eq(experimentResultReleaseImages.releaseId, release.id);
  for (const write of [
    db
      .update(experimentResultReleases)
      .set({ label: "Finaler" })
      .where(released),
    // Not even its author's name, which outlives their account.
    db
      .update(experimentResultReleases)
      .set({ createdBy: null })
      .where(released),
    db.delete(experimentResultReleases).where(released),
    db
      .update(experimentResultReleaseImages)
      .set({ annotationRevisionId: null })
      .where(evidence),
    db.delete(experimentResultReleaseImages).where(evidence),
  ])
    await expect(write.execute()).rejects.toMatchObject(immutable);
});

test("a release reads back a page at a time, under the settings it was made with", async () => {
  const { experiment, version } = await observedTwice("Read back");
  const release = await publish(experiment.id, "Read back");
  await updateExperiment({
    ...settingsOf(experiment),
    measurement: {
      baselineMode: "fixed_count",
      numeratorClasses: [version.classes[0]!],
      defaultInitialCount: 50,
    },
  });
  const ref = { experiment: experiment.id, release: release.id };
  const all = { treatment: null, page: 1, pageSize: 50 };
  const read = async () =>
    JSON.stringify(await releaseSheetDetail({ ...ref, ...all }));
  const before = await read();
  await setCurrentVersion({ model: version.modelId, version: version.id });
  await setModelSettings({
    model: version.modelId,
    numeratorClasses: [version.classes[1]!],
    denominatorClasses: [version.classes[1]!],
    area: "dish",
    annotation: {
      instructions: "Count only what has a root.",
      coreSize: 512,
      halo: 64,
      displayScale: 2,
    },
  });
  // Not one byte of it follows the model it was made with.
  expect(await read()).toBe(before);
  const sheet = await releaseSheetDetail({ ...ref, ...all });
  expect(sheet.model).toEqual({
    id: version.modelId,
    name: expect.any(String),
    classes: version.classes,
  });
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
