import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import {
  type ModelBundle,
  modelBundleSchema,
} from "../../domain/models/bundle";
import { ModelUploadNotFoundError } from "../../domain/models/errors";
import { STANDARD_RECIPE } from "../../domain/training/recipes";
import { storeAnnotation } from "../annotations/public";
import { addModelSamples, setSampleSplit } from "../corpus/public";
import { blobExists, putImmutableBlob } from "../infra/blobs/store";
import { database } from "../infra/db/client";
import {
  modelUploads,
  modelVersions,
  trainingSnapshotImages,
  trainingSnapshots,
} from "../infra/db/schema";
import { contentDigest } from "../infra/digest";
import { modelDetail, versionComparisonDetail } from "../queries/public";
import { storeTexts } from "../testing/images";
import { importModelUpload } from "../training/public";
import {
  collectUnreferencedModelWeights,
  openModelWeights,
  prepareModelUpload,
  uploadModelWeights,
} from "./publication";
import {
  createModel,
  readCurrentVersionId,
  setCurrentVersion,
} from "./registry";

const weights = new TextEncoder().encode("already-trained-weights");
function bundle(): ModelBundle {
  return {
    schemaVersion: 1,
    classes: ["seed"],
    weights: { digest: contentDigest(weights), bytes: weights.length },
    inference: {
      area: "image",
      confidence: 0.26,
      imageSize: 1536,
      maxDetections: 500,
      endToEnd: false,
    },
    training: STANDARD_RECIPE,
    validation: {
      precision: 0.5,
      recall: 0.6,
      map50: 0.7,
      map50To95: 0.4,
      fitness: 0.4,
    },
    provenance: {
      corpus: {
        fingerprint: null,
        snapshotId: null,
        description: "External experiment; training membership unavailable",
      },
      selectedEpoch: 50,
      codeRevision: null,
      effectiveParameters: { nbs: 8 },
    },
  };
}
async function model(name: string) {
  return createModel({ id: name, name, classes: ["seed"] });
}

test("local artifacts register idempotently with an offline record and preserve the current version", async () => {
  const m = await model("import-independent");
  const manifest = bundle();
  await expect(
    prepareModelUpload(m.id, {
      ...manifest,
      provenance: {
        ...manifest.provenance,
        selectedEpoch: manifest.training.parameters.epochs + 1,
      },
    }),
  ).rejects.toThrow(/Selected epoch exceeds/);
  const reservation = await prepareModelUpload(m.id, manifest);
  await expect(importModelUpload(reservation.uploadId)).rejects.toThrow(
    /Upload weights/,
  );
  await expect(
    uploadModelWeights(reservation.uploadId, new Uint8Array([1])),
  ).rejects.toThrow(/digest or size/);
  await uploadModelWeights(reservation.uploadId, weights);
  const v = await importModelUpload(reservation.uploadId);
  expect(
    await (
      await database()
    )
      .select({
        selectedEpoch: modelVersions.selectedEpoch,
        runId: modelVersions.trainingRecordId,
      })
      .from(modelVersions)
      .where(eq(modelVersions.id, v.id)),
  ).toEqual([
    {
      selectedEpoch: manifest.provenance.selectedEpoch,
      runId: expect.stringMatching(/^train-[a-f0-9]{64}$/),
    },
  ]);
  expect(v.source.kind).toBe("import");
  expect(await readCurrentVersionId(m.id, await database())).toBeNull();
  expect(await importModelUpload(reservation.uploadId)).toEqual(v);
  const again = await prepareModelUpload(m.id, manifest);
  expect(again.uploadId).toBe(reservation.uploadId);
  const downloaded = new Uint8Array(
    await new Response((await openModelWeights(v.id)).stream).arrayBuffer(),
  );
  expect(downloaded).toEqual(weights);
  await setCurrentVersion({ model: m.id, version: v.id });
  expect(await readCurrentVersionId(m.id, await database())).toBe(v.id);
  const revised = bundle();
  revised.inference.confidence = 0.4;
  const other = await prepareModelUpload(m.id, revised);
  await uploadModelWeights(other.uploadId, weights);
  const v2 = await importModelUpload(other.uploadId);
  expect(v2.id).not.toBe(v.id);
  expect(await readCurrentVersionId(m.id, await database())).toBe(v.id);
  await setCurrentVersion({ model: m.id, version: v2.id });
  await setCurrentVersion({ model: m.id, version: v.id });
  expect(await readCurrentVersionId(m.id, await database())).toBe(v.id);
});

test("a version finds the classes its bundle names, which may be fewer than its model declares", async () => {
  const m = await createModel({
    id: "import-fewer-classes",
    name: "import-fewer-classes",
    classes: ["seed", "germinated", "dead"],
  });
  const manifest = { ...bundle(), classes: ["seed", "dead"] };
  const reservation = await prepareModelUpload(m.id, manifest);
  await uploadModelWeights(reservation.uploadId, weights);
  expect((await importModelUpload(reservation.uploadId)).classes).toEqual([
    "seed",
    "dead",
  ]);
  await expect(
    prepareModelUpload(m.id, { ...bundle(), classes: ["dead", "seed"] }),
  ).rejects.toThrow(/in the model's order/);
});

test("bundle validation rejects mismatched classes and unsupported inference pipelines", async () => {
  const m = await model("import-validation");
  const b = bundle();
  b.classes = ["other"];
  await expect(prepareModelUpload(m.id, b)).rejects.toThrow(/classes/);
  expect(
    modelBundleSchema.safeParse({
      ...bundle(),
      inference: { ...bundle().inference, mode: "tiled" },
    }).success,
  ).toBeFalse();
});

test("only expired unregistered reservations are collected; renewal and committed versions remain rooted", async () => {
  const m = await model("import-collection");
  const a = await prepareModelUpload(m.id, bundle());
  await uploadModelWeights(a.uploadId, weights);
  const db = await database();
  const [row] = await db
    .select()
    .from(modelUploads)
    .where(eq(modelUploads.id, a.uploadId));
  expect(await collectUnreferencedModelWeights()).not.toContain(
    row!.weightsKey,
  );
  await db
    .update(modelUploads)
    .set({ expiresAt: new Date(0) })
    .where(eq(modelUploads.id, a.uploadId));
  await expect(importModelUpload(a.uploadId)).rejects.toThrow(/expired/);
  expect(await collectUnreferencedModelWeights()).toContain(row!.weightsKey);
  expect(await blobExists(row!.weightsKey)).toBeFalse();
  const renewed = await prepareModelUpload(m.id, bundle());
  await uploadModelWeights(renewed.uploadId, weights);
  const v = await importModelUpload(renewed.uploadId);
  await db
    .update(modelUploads)
    .set({ expiresAt: new Date(0) })
    .where(eq(modelUploads.id, renewed.uploadId));
  expect(await collectUnreferencedModelWeights()).not.toContain(
    row!.weightsKey,
  );
  expect(
    await db
      .select()
      .from(modelUploads)
      .where(eq(modelUploads.id, renewed.uploadId)),
  ).toEqual([]);
  expect((await openModelWeights(v.id)).size).toBe(weights.length);
});

test("a late PUT for an expired reservation cannot supply its replacement", async () => {
  const m = await model("late-model-weights");
  const { uploadId } = await prepareModelUpload(m.id, bundle());
  const db = await database();
  const [expired] = await db
    .update(modelUploads)
    .set({ expiresAt: new Date(0) })
    .where(eq(modelUploads.id, uploadId))
    .returning();
  await collectUnreferencedModelWeights();
  expect((await prepareModelUpload(m.id, bundle())).uploadId).toBe(uploadId);
  await putImmutableBlob(expired!.weightsKey, weights);
  await expect(importModelUpload(uploadId)).rejects.toThrow(/Upload weights/);
  await uploadModelWeights(uploadId, weights);
  const version = await importModelUpload(uploadId);
  expect(await collectUnreferencedModelWeights()).toContain(
    expired!.weightsKey,
  );
  expect((await openModelWeights(version.id)).size).toBe(weights.length);
});

test("a legacy reservation with staged weights can register without a second upload", async () => {
  const m = await model("legacy-staged-weights");
  const { uploadId } = await prepareModelUpload(m.id, bundle());
  const key = `model-artifacts/${uploadId}/${contentDigest(weights)}`;
  await (
    await database()
  )
    .update(modelUploads)
    .set({ weightsKey: key })
    .where(eq(modelUploads.id, uploadId));
  await putImmutableBlob(key, weights);
  const version = await importModelUpload(uploadId);
  expect((await openModelWeights(version.id)).size).toBe(weights.length);
});

test("an unknown upload has its own typed refusal", async () => {
  await expect(
    uploadModelWeights("unknown-upload", weights),
  ).rejects.toBeInstanceOf(ModelUploadNotFoundError);
  await expect(importModelUpload("unknown-upload")).rejects.toMatchObject({
    code: "model_upload_not_found",
  });
});

test("comparisons exclude either import's training digests and flag unknown overlap on either side", async () => {
  const { id } = await model("offline-benchmark");
  const [first, second, snapshotTrain, heldOut] = await storeTexts([
    "offline-a",
    "offline-b",
    "offline-snapshot",
    "offline-c",
  ]);
  for (const digest of [first!, second!, snapshotTrain!, heldOut!]) {
    await addModelSamples({
      model: id,
      images: [{ digest, filename: `${digest}.jpg` }],
    });
    await setSampleSplit({ model: id, digest, split: "val" });
    await storeAnnotation({ digest, modelId: id }, [], null, "reviewer", {
      kind: "save",
      complete: true,
    });
  }
  async function imported(trainDigests?: string[], snapshotId?: string) {
    const manifest = bundle();
    if (snapshotId) manifest.provenance.corpus.snapshotId = snapshotId;
    if (trainDigests) manifest.provenance.corpus.trainDigests = trainDigests;
    const reservation = await prepareModelUpload(id, manifest);
    await uploadModelWeights(reservation.uploadId, weights);
    return importModelUpload(reservation.uploadId);
  }
  const current = await imported([first!]),
    candidate = await imported([second!]),
    legacy = await imported();
  await setCurrentVersion({ model: id, version: current.id });
  expect(await versionComparisonDetail(id, candidate.id)).toMatchObject({
    heldOut: 2,
    images: [heldOut!, snapshotTrain!].sort().map((digest) => ({ digest })),
    unknownTrainingOverlap: false,
  });
  expect(await versionComparisonDetail(id, legacy.id)).toMatchObject({
    heldOut: 2,
    unknownTrainingOverlap: true,
  });
  const db = await database();
  const snap = "snapshot-local-comparison";
  await db.insert(trainingSnapshots).values({
    id: snap,
    modelId: id,
    classes: ["seed"],
    area: "image",
    createdAt: new Date(),
  });
  await db.insert(trainingSnapshotImages).values({
    snapshotId: snap,
    modelId: id,
    imageId: snapshotTrain!,
    split: "train",
    annotation: {
      schemaVersion: 1,
      image: { digest: snapshotTrain!, width: 1, height: 1 },
      instances: [],
    },
  });
  const local = await imported(undefined, snap);
  expect(await versionComparisonDetail(id, local.id)).toMatchObject({
    heldOut: 1,
    unknownTrainingOverlap: false,
    images: [{ digest: heldOut }],
  });
  await setCurrentVersion({ model: id, version: legacy.id });
  expect(await versionComparisonDetail(id, candidate.id)).toMatchObject({
    heldOut: 1,
    images: [{ digest: heldOut }],
    unknownTrainingOverlap: true,
  });
  for (const tab of ["samples", "experiments"] as const) {
    const detail = await modelDetail(id, "viewer", undefined, tab);
    expect(detail).not.toHaveProperty("versions");
    expect(detail).toMatchObject({ tab, records: { samples: 4 } });
    if (tab === "samples")
      expect(detail).toMatchObject({
        confirmed: 4,
        confirmedTrain: 3,
        validation: 1,
      });
  }
});
