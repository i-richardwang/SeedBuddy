import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { ValidationError } from "../../domain/errors";
import { SEED_DETECTOR_MODEL_ID } from "../../domain/models/builtins";
import {
  ClassInvalidError,
  ModelNameTakenError,
  ModelNotFoundError,
  ModelUsageConflictError,
  ModelVersionNotFoundError,
} from "../../domain/models/errors";
import {
  DEFAULT_MODEL_ANNOTATION,
  modelVersionSchema,
  sameModelVersion,
} from "../../domain/models/schema";
import {
  cancelAnnotationRun,
  createAnnotationRun,
  discardCancelledRuns,
} from "../annotation-runs/public";
import { createChangeset, storeAnnotation } from "../annotations/public";
import { setExperimentVersionPin } from "../experiments/lifecycle";
import { unassignObservationImage } from "../experiments/observation-images";
import { deleteObservation } from "../experiments/public";
import { collectImages } from "../images/public";
import { database } from "../infra/db/client";
import { connect } from "../infra/db/connection";
import {
  annotations,
  images,
  modelVersions,
  trainingSnapshots,
} from "../infra/db/schema";
import { versionOptions } from "../queries/model-options";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../testing/contention";
import { observeImagesForModel } from "../testing/experiments";
import { storeTexts } from "../testing/images";
import {
  registerTrainedVersion,
  seedVersion,
  singleClassVersion,
} from "../testing/models";
import {
  createModel,
  deleteModel,
  installBuiltinModels,
  listModels,
  listModelVersions,
  readCurrentVersionId,
  readModelVersion,
  registerModel,
  registerModelVersion,
  restoreModelVersion,
  retireModelVersion,
  setCurrentVersion,
  setModelSettings,
} from "./registry";

test("a version is registered once and its contents may not change", async () => {
  const model = await registerModel(
    {
      id: "registry-detector",
      name: "Registry detector",
      classes: ["seed"],
      numeratorClasses: ["seed"],
      denominatorClasses: ["seed"],
      area: "image",
      annotation: DEFAULT_MODEL_ANNOTATION,
    },
    await database(),
  );
  const candidate = await registerTrainedVersion(model.id);
  const delivery = {
    trainingRecordId:
      candidate.source.kind === "training_run"
        ? candidate.source.trainingRunId
        : "",
    weightsKey: "test",
    selectedEpoch: null,
  };
  const version = await registerModelVersion(
    candidate,
    await database(),
    delivery,
  );
  expect(await listModels()).toContainEqual(model);
  expect(await readModelVersion(version.id, await database())).toEqual(version);
  expect(sameModelVersion(version, candidate)).toBeTrue();
  expect(
    modelVersionSchema.safeParse({
      ...candidate,
      artifact: {
        kind: "ultralytics",
        digest: "c".repeat(64),
        weights: { digest: "c".repeat(64), bytes: 10 },
      },
    }).success,
  ).toBeFalse();
  await expect(
    registerModelVersion(
      {
        ...candidate,
        artifact: { ...candidate.artifact, digest: "e".repeat(64) },
      },
      await database(),
      delivery,
    ),
  ).rejects.toThrow(/already registered with different contents/);
});

test("a version finds only classes its model declares, in the model's order", async () => {
  const db = await database();
  const model = await registerModel(
    {
      id: "class-bound-detector",
      name: "Class-bound detector",
      classes: ["seed", "germinated", "dead"],
      numeratorClasses: ["seed", "germinated", "dead"],
      denominatorClasses: ["seed", "germinated", "dead"],
      area: "image",
      annotation: DEFAULT_MODEL_ANNOTATION,
    },
    db,
  );
  const original = await registerTrainedVersion(model.id);
  if (original.source.kind !== "training_run")
    throw new Error("Missing managed fixture");
  const delivery = {
    trainingRecordId: original.source.trainingRunId,
    weightsKey: "test",
    selectedEpoch: null,
  };
  const version = (suffix: string, classes: string[]) => ({
    ...original,
    id: `class-bound-${suffix}`,
    classes,
  });
  const fewer = await registerModelVersion(
    version("fewer", ["seed"]),
    db,
    delivery,
  );
  expect(fewer.classes).toEqual(["seed"]);
  expect(await readModelVersion(fewer.id, db)).toEqual(fewer);
  await expect(
    registerModelVersion(version("unknown", ["seed", "shoot"]), db, delivery),
  ).rejects.toThrow(/declares, in its order/);
  await expect(
    registerModelVersion(version("reordered", ["dead", "seed"]), db, delivery),
  ).rejects.toThrow(/declares, in its order/);
});

test("every registered version is listed newest first", async () => {
  const model = await registerModel(
    {
      id: "listing-detector",
      name: "Listing detector",
      classes: ["seed"],
      numeratorClasses: ["seed"],
      denominatorClasses: ["seed"],
      area: "image",
      annotation: DEFAULT_MODEL_ANNOTATION,
    },
    await database(),
  );
  const older = await registerTrainedVersion(
    model.id,
    "v1",
    "image",
    "2026-08-27T00:00:00.000Z",
  );
  const newer = await registerTrainedVersion(
    model.id,
    "v2",
    "image",
    "2026-08-28T00:00:00.000Z",
  );
  const listed = (await listModelVersions(model.id)).map(({ id }) => id);
  expect(listed).toContain(older.id);
  expect(listed.indexOf(newer.id)).toBeLessThan(listed.indexOf(older.id));
});

test("a task exists as soon as it is named, before anything can answer it", async () => {
  const model = await createModel({
    id: "germination-detector",
    name: "Germination detector",
    classes: ["germinated"],
  });
  expect(model).toEqual({
    id: "germination-detector",
    name: "Germination detector",
    classes: ["germinated"],
    numeratorClasses: ["germinated"],
    denominatorClasses: ["germinated"],
    area: "image",
    annotation: DEFAULT_MODEL_ANNOTATION,
  });
  const framed = await setModelSettings({
    model: model.id,
    numeratorClasses: model.numeratorClasses,
    denominatorClasses: model.denominatorClasses,
    area: "dish",
    annotation: { ...DEFAULT_MODEL_ANNOTATION, instructions: "Box seeds" },
  });
  expect(framed.area).toBe("dish");
  expect(framed.annotation.instructions).toBe("Box seeds");
  expect(
    await registerModel(
      { ...model, area: "image", annotation: DEFAULT_MODEL_ANNOTATION },
      await database(),
    ),
  ).toEqual(framed);
  await expect(
    registerModel({ ...model, classes: ["seed"] }, await database()),
  ).rejects.toThrow(/different contents/);
  expect((await listModels()).map(({ id }) => id)).toContain(
    "germination-detector",
  );
  expect(await listModelVersions("germination-detector")).toEqual([]);

  await expect(
    createModel({
      id: "germination-detector",
      name: "Something else",
      classes: ["seed"],
    }),
  ).rejects.toBeInstanceOf(ModelNameTakenError);
});

test("a task suggests every class for both counts unless it names fewer, and the suggestion is a setting", async () => {
  const request = {
    id: "state-detector",
    name: "State detector",
    classes: ["seed", "germinated", "empty"],
  };
  for (const classes of [
    { numeratorClasses: ["seed", "shoot"] },
    { denominatorClasses: ["seed", "shoot"] },
  ])
    await expect(
      createModel({ ...request, ...classes }),
    ).rejects.toBeInstanceOf(ClassInvalidError);
  const model = await createModel({
    ...request,
    denominatorClasses: ["germinated", "seed"],
  });
  expect(model.numeratorClasses).toEqual(request.classes);
  expect(model.denominatorClasses).toEqual(["seed", "germinated"]);

  const settings = {
    model: model.id,
    area: model.area,
    annotation: model.annotation,
    numeratorClasses: ["germinated"],
    denominatorClasses: ["empty", "germinated", "seed"],
  };
  await expect(
    setModelSettings({ ...settings, numeratorClasses: ["shoot"] }),
  ).rejects.toBeInstanceOf(ClassInvalidError);
  await expect(
    setModelSettings({ ...settings, denominatorClasses: ["shoot"] }),
  ).rejects.toBeInstanceOf(ClassInvalidError);
  const changed = await setModelSettings(settings);
  expect(changed.numeratorClasses).toEqual(["germinated"]);
  expect(changed.denominatorClasses).toEqual(model.classes);
  expect(await registerModel(model, await database())).toEqual(changed);
});

test("a task nothing records against can be withdrawn", async () => {
  await createModel({
    id: "withdrawn-detector",
    name: "Withdrawn detector",
    classes: ["seed"],
  });
  await deleteModel({ model: "withdrawn-detector" });
  expect((await listModels()).map(({ id }) => id)).not.toContain(
    "withdrawn-detector",
  );

  await expect(
    deleteModel({ model: "withdrawn-detector" }),
  ).rejects.toBeInstanceOf(ModelNotFoundError);
  await expect(
    deleteModel({ model: SEED_DETECTOR_MODEL_ID }),
  ).rejects.toBeInstanceOf(ModelUsageConflictError);
});

test("a review outliving its observation still holds its model", async () => {
  const modelId = "reviewed-detector";
  await createModel({
    id: modelId,
    name: "Reviewed detector",
    classes: ["seed"],
  });
  const observed = await observeImagesForModel(
    "Reviewed images",
    ["reviewed"],
    modelId,
  );
  await storeAnnotation({ digest: observed.digests[0]!, modelId }, [], null);
  await unassignObservationImage(observed.images[0]!);
  await deleteObservation({
    experiment: observed.experiment.id,
    observation: observed.observation.id,
  });

  await expect(deleteModel({ model: modelId })).rejects.toBeInstanceOf(
    ModelUsageConflictError,
  );
});

contendedTest(
  "a version recorded while a withdrawal waits still holds the model",
  async () => {
    const model = await registerModel(
      {
        id: "contended-detector",
        name: "Contended detector",
        classes: ["seed"],
        numeratorClasses: ["seed"],
        denominatorClasses: ["seed"],
        area: "image",
        annotation: DEFAULT_MODEL_ANNOTATION,
      },
      await database(),
    );
    const other = await connect(testDatabaseUrl!);
    let record = (): void => {};
    let commit = (): void => {};
    const recorded = new Promise<void>((resolve) => {
      record = resolve;
    });
    const committed = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const recording = other.db.transaction(async (db) => {
      await db.insert(modelVersions).values({
        id: "contended-detector-v1",
        modelId: model.id,
        classes: model.classes,
        createdAt: new Date("2026-09-11T00:00:00.000Z"),
        source: { kind: "retired", definition: "contended-v1" },
        artifact: null,
      });
      record();
      await committed;
    });

    try {
      await recorded;
      const withdrawal = deleteModel({ model: model.id });
      await waitForLockContention(testDatabaseUrl!);
      commit();
      await recording;
      await expect(withdrawal).rejects.toBeInstanceOf(ModelUsageConflictError);
    } finally {
      commit();
      await recording.catch(() => {});
      await other.close();
    }

    expect((await listModels()).map(({ id }) => id)).toContain(model.id);
  },
);

test("the current version is one of the model's own, and a restart keeps the one chosen", async () => {
  const other = await singleClassVersion("registry-other", "other-v1");
  await expect(
    setCurrentVersion({ model: SEED_DETECTOR_MODEL_ID, version: other.id }),
  ).rejects.toBeInstanceOf(ModelVersionNotFoundError);

  const trained = await registerTrainedVersion(
    SEED_DETECTOR_MODEL_ID,
    "registry-restart",
  );
  await setCurrentVersion({
    model: SEED_DETECTOR_MODEL_ID,
    version: trained.id,
  });
  try {
    await installBuiltinModels(await database());
    expect(
      await readCurrentVersionId(SEED_DETECTOR_MODEL_ID, await database()),
    ).toBe(trained.id);
  } finally {
    await setCurrentVersion({
      model: SEED_DETECTOR_MODEL_ID,
      version: (await seedVersion()).id,
    });
  }
});

test.each(["revision", "changeset", "annotation run", "dataset snapshot"])(
  "standalone %s history holds its model",
  async (record) => {
    const model = await createModel({
      id: `held-by-${record.replaceAll(" ", "-")}`,
      name: `Held by ${record}`,
      classes: ["seed"],
    });
    const db = await database();
    if (record === "revision") {
      const [digest] = await storeTexts(["isolated-revision"]);
      const ref = { modelId: model.id, digest: digest! };
      await storeAnnotation(ref, [], null);
      await db.delete(annotations).where(eq(annotations.modelId, model.id));
      await db
        .update(images)
        .set({ receivedAt: new Date(0) })
        .where(eq(images.id, ref.digest));
      await collectImages(discardCancelledRuns);
      expect(
        await db
          .select({ id: images.id })
          .from(images)
          .where(eq(images.id, ref.digest)),
      ).toEqual([{ id: ref.digest }]);
    } else if (record === "dataset snapshot") {
      await db.insert(trainingSnapshots).values({
        id: "unreferenced-snapshot",
        modelId: model.id,
        classes: model.classes,
        area: model.area,
        createdAt: new Date(),
      });
    } else if (record === "annotation run") {
      const [digest] = await storeTexts(["isolated-run"]);
      const ref = { digest: digest!, modelId: model.id };
      await setModelSettings({
        model: model.id,
        numeratorClasses: model.classes,
        denominatorClasses: model.classes,
        area: "image",
        annotation: { ...model.annotation, instructions: "Box seeds" },
      });
      await createAnnotationRun({ ref, input: null, scope: null });
      await expect(deleteModel({ model: model.id })).rejects.toBeInstanceOf(
        ModelUsageConflictError,
      );
      await cancelAnnotationRun(ref);
    } else {
      await createChangeset(model.id, "Draft", "agent");
    }
    await expect(deleteModel({ model: model.id })).rejects.toBeInstanceOf(
      ModelUsageConflictError,
    );
  },
);

test("retirement preserves pins and delivery, fences new selections and restores eligibility", async () => {
  const model = "retirement-test";
  const current = await singleClassVersion(model, "current");
  const candidate = await registerTrainedVersion(model, "candidate");
  const ref = { model, version: candidate.id };
  const db = await database();
  const { experiment } = await observeImagesForModel(
    "Historical pin",
    ["historic"],
    model,
  );
  await setExperimentVersionPin({
    experiment: experiment.id,
    versionId: candidate.id,
  });
  await expect(
    retireModelVersion({ model, version: current.id }),
  ).rejects.toThrow(/current/);
  const retired = await retireModelVersion(ref);
  expect(retired.retiredAt).toBeTruthy();
  expect(retired.artifact).toEqual(candidate.artifact);
  expect(await retireModelVersion(ref)).toEqual(retired);
  expect(await versionOptions(model, db)).toEqual([{ id: current.id }]);
  expect(
    (
      await setExperimentVersionPin({
        experiment: experiment.id,
        versionId: candidate.id,
      })
    ).pinnedVersionId,
  ).toBe(candidate.id);
  await setExperimentVersionPin({ experiment: experiment.id, versionId: null });
  await expect(
    setExperimentVersionPin({
      experiment: experiment.id,
      versionId: candidate.id,
    }),
  ).rejects.toThrow(/retired/);
  await expect(setCurrentVersion(ref)).rejects.toThrow(/Restore/);
  expect((await restoreModelVersion(ref)).retiredAt).toBeNull();
  expect((await setCurrentVersion(ref)).id).toBe(candidate.id);
});

test("creating a model with invalid annotation geometry throws a ValidationError", async () => {
  await expect(
    createModel({
      id: "invalid-geometry-model",
      name: "Invalid geometry model",
      classes: ["seed"],
      annotation: { coreSize: 16, halo: 32, displayScale: 1, instructions: "" },
    }),
  ).rejects.toBeInstanceOf(ValidationError);
});
