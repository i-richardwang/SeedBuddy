import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { requiredManualClasses } from "../src/domain/experiments/measurement";
import type { Tally } from "../src/domain/models/classes";
import { experimentWorkbook } from "../src/features/experiments/workbook";
import { executeAgentOperation } from "../src/server/agent/execution";
import { storeAnnotation } from "../src/server/annotations/public";
import { addModelSamples } from "../src/server/corpus/public";
import { listSampleOverviews } from "../src/server/corpus/records";
import { createObservation } from "../src/server/experiments/observations";
import {
  archiveExperiment,
  recordCultureEvents,
  unarchiveExperiment,
} from "../src/server/experiments/public";
import {
  markImageUnclear,
  setImageDishOverride,
} from "../src/server/images/public";
import {
  maintainInferenceTasks,
  readInferenceTask,
} from "../src/server/inference/public";
import { database } from "../src/server/infra/db/client";
import {
  experimentArchivedImagePins,
  experimentCultureEvents,
  manualReadingHeads,
  users,
} from "../src/server/infra/db/schema";
import { createModel, setCurrentVersion } from "../src/server/models/registry";
import { experimentDesign } from "../src/server/queries/experiment-design";
import { experimentFrame } from "../src/server/queries/experiment-frame";
import { experimentRecordsDetail } from "../src/server/queries/experiment-records-detail";
import { signInAs } from "../src/server/testing/auth";
import {
  createExperiment,
  enterCounts,
  observeImages,
  unitSeries,
  unitsOf,
} from "../src/server/testing/experiments";
import {
  analyzedWithDish,
  countedResult,
  FIXTURE_COVERAGE,
} from "../src/server/testing/images";
import { seedDetectionResult } from "../src/server/testing/inference";
import { registerTrainedVersion } from "../src/server/testing/models";
import {
  ULTRALYTICS_RUNTIME,
  ultralyticsWorker,
} from "../src/server/testing/workers";

const seed = (id: string, x: number) => ({
  id,
  class: "seed",
  bbox: { x, y: 1, width: 5, height: 5 },
});

/** Everything the workbench and the workbook say about one experiment. */
async function reads(experiment: string) {
  const db = await database();
  const records = (await experimentRecordsDetail(experiment))!;
  const units = await unitsOf(experiment);
  const frame = await experimentFrame(
    (await experimentDesign(experiment, db))!,
    db,
  );
  const shown = [];
  for (const unit of units.values()) {
    const series = (await unitSeries({ experiment, unit }))!;
    const { review, unclear, failure } = series.shown!;
    shown.push({ review, unclear, failure, series: series.observations });
  }
  return {
    images: [...records.images].sort((a, b) =>
      a.filename.localeCompare(b.filename),
    ),
    workbook: experimentWorkbook(records, "2026-09-01"),
    progress: frame.progress,
    pendingAiImages: frame.pendingAiImages,
    shown,
  };
}

test("an archived experiment keeps its evidence while active readings follow the shared images", async () => {
  const { id: model } = await createModel({
    id: "archived-evidence",
    name: "Archived evidence",
    classes: ["seed"],
    area: "dish",
  });
  const version = await registerTrainedVersion(model, "archived-dish", "dish");
  await setCurrentVersion({ model, version: version.id });
  const contents = ["evidence-confirmed", "evidence-detected"];
  const archived = await observeImages("Evidence archived", contents, version);
  const active = await observeImages("Evidence active", contents, version);
  const [confirmed, read] = archived.digests as [string, string];
  await addModelSamples({
    model,
    images: [{ digest: read, filename: "evidence-detected.jpg" }],
  });
  const detections: Record<string, Tally> = {
    [contents[0]!]: { seed: 2 },
    [contents[1]!]: { seed: 3 },
  };
  for (const [index, content] of contents.entries()) {
    const digest = archived.digests[index]!;
    await analyzedWithDish(digest);
    await seedDetectionResult(
      { digest, versionId: version.id },
      await countedResult(
        version,
        content,
        detections[content]!,
        ULTRALYTICS_RUNTIME,
      ),
      ultralyticsWorker,
    );
  }
  const first = await storeAnnotation(
    { digest: confirmed, modelId: model },
    [seed("a", 1)],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );

  await archiveExperiment({ experiment: archived.experiment.id });
  const frozen = await reads(archived.experiment.id);
  expect(frozen.images).toMatchObject([
    { state: "reviewed", annotationTally: { seed: 1 }, unclear: false },
    { state: "analyzed", detectionTally: { seed: 3 }, unclear: false },
  ]);
  expect(await reads(active.experiment.id)).toMatchObject({
    images: frozen.images.map(({ state, annotationTally, detectionTally }) => ({
      state,
      annotationTally,
      detectionTally,
    })),
  });

  await markImageUnclear({ digest: read });
  await storeAnnotation(
    { digest: confirmed, modelId: model },
    [seed("a", 1), seed("b", 20)],
    first.revisionId,
    "reviewer",
    { kind: "save", complete: true },
  );
  await setImageDishOverride({
    digest: read,
    override: { kind: "dish", circle: { x: 30, y: 30, radius: 20 } },
  });

  expect(await reads(archived.experiment.id)).toEqual(frozen);
  const followed = await reads(active.experiment.id);
  expect(followed.images).toMatchObject([
    { state: "reviewed", annotationTally: { seed: 2 }, unclear: false },
    { state: "pending", detectionTally: null, unclear: true },
  ]);
  expect(followed.workbook).not.toEqual(frozen.workbook);
  expect(followed.progress.waiting).toBe(1);
  const target = { digest: read, versionId: version.id };
  await maintainInferenceTasks();
  expect(await readInferenceTask(target)).toMatchObject({ status: "queued" });
  expect(await listSampleOverviews(model)).toMatchObject([
    { state: "unread", detectionCount: null, inferenceStatus: "queued" },
  ]);
  await seedDetectionResult(
    target,
    await countedResult(
      version,
      contents[1]!,
      { seed: 5 },
      ULTRALYTICS_RUNTIME,
    ),
    ultralyticsWorker,
  );
  expect((await reads(active.experiment.id)).images[1]).toMatchObject({
    state: "analyzed",
    detectionTally: { seed: 5 },
  });
  expect(await reads(archived.experiment.id)).toEqual(frozen);

  await unarchiveExperiment({ experiment: archived.experiment.id });
  expect(
    await (
      await database()
    ).$count(
      experimentArchivedImagePins,
      eq(experimentArchivedImagePins.experimentId, archived.experiment.id),
    ),
  ).toBe(0);
  expect((await reads(archived.experiment.id)).images).toMatchObject([
    { state: "reviewed", annotationTally: { seed: 2 }, unclear: false },
    { state: "analyzed", detectionTally: { seed: 5 }, unclear: true },
  ]);

  // Archiving while a framing has no detection yet pins the lack of one.
  await setImageDishOverride({
    digest: read,
    override: { kind: "dish", circle: FIXTURE_COVERAGE.circle },
  });
  await archiveExperiment({ experiment: archived.experiment.id });
  expect((await reads(archived.experiment.id)).images[1]).toMatchObject({
    state: "unread",
    detectionTally: null,
  });
});

test("manual readings and culture events name whoever recorded them", async () => {
  const web = (await signInAs("member")).user.id;
  const agent = (await signInAs("member")).user.id;
  const experiment = await createExperiment({
    name: "Recorded by",
    inoculatedOn: "2026-08-01",
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const tally = Object.fromEntries(
    requiredManualClasses(experiment.measurement, day).map((name) => [name, 1]),
  );
  const reading = {
    experiment: experiment.id,
    observation: day.id,
    readings: [{ unit: units.get("A-1")!, tally }],
  };
  const db = await database();
  const recordedBy = async () => ({
    reading: (
      await db
        .select({ by: manualReadingHeads.recordedBy })
        .from(manualReadingHeads)
        .where(
          and(
            eq(manualReadingHeads.experimentId, experiment.id),
            eq(manualReadingHeads.unitId, units.get("A-1")!),
          ),
        )
    )[0]?.by,
    events: (
      await db
        .select({ by: experimentCultureEvents.recordedBy })
        .from(experimentCultureEvents)
        .where(eq(experimentCultureEvents.experimentId, experiment.id))
    ).map((row) => row.by),
  });

  await enterCounts(reading, undefined, web);
  await recordCultureEvents(
    {
      experiment: experiment.id,
      observation: day.id,
      units: [units.get("A-1")!],
      type: "contaminated",
    },
    undefined,
    web,
  );
  expect(await recordedBy()).toEqual({ reading: web, events: [web] });

  // Entering the same count again is no new count, so it stays with whoever made it.
  const [standing] = await enterCounts(reading, undefined, agent);
  expect((await recordedBy()).reading).toBe(web);
  const recounted = {
    ...reading,
    readings: [
      {
        unit: units.get("A-1")!,
        tally: { ...tally, germinated: 9 },
        expectedRevisionId: standing!.revisionId,
      },
    ],
  };
  expect(
    await executeAgentOperation("enter-manual-readings", recounted, agent),
  ).toMatchObject({ ok: true });
  expect((await recordedBy()).reading).toBe(agent);

  await db.delete(users).where(eq(users.id, web));
  expect(await recordedBy()).toEqual({ reading: agent, events: [null] });
});
