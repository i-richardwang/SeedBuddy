import { expect, spyOn, test } from "bun:test";
import { strToU8, zipSync } from "fflate";

import type { ModelBundle } from "../../domain/models/bundle";
import { YOLO26N_WHOLE_RECIPE } from "../../domain/training/recipes";
import * as modelFunctions from "../../functions/models";
import { importModelBundle, readModelBundle } from "./import-bundle";

const weights = strToU8("detector");
const manifest: ModelBundle = {
  schemaVersion: 1,
  classes: ["seed"],
  weights: { digest: "a".repeat(64), bytes: weights.length },
  inference: {
    area: "dish",
    imageSize: 768,
    maxDetections: 25,
    confidence: 0.5,
    endToEnd: false,
  },
  training: YOLO26N_WHOLE_RECIPE,
  validation: {
    map50: 0.9,
    map50To95: 0.8,
    precision: 0.7,
    recall: 0.6,
    fitness: 0.75,
  },
  provenance: {
    corpus: { snapshotId: null, description: "Offline", fingerprint: null },
    selectedEpoch: null,
    codeRevision: null,
    effectiveParameters: {},
  },
};
const entries = {
  "bundle.json": strToU8(JSON.stringify(manifest)),
  "weights.pt": weights,
  "history.json": strToU8('{"epochs":[],"runId":"external"}'),
};
const files = Object.entries(entries).map(
  ([name, bytes]) => new File([new Uint8Array(bytes)], name),
);
test.each(["zip", "files"])(
  "portable %s bundle keeps weights, recipe and optional history",
  async (format) => {
    const result = await readModelBundle(
      format === "zip"
        ? [new File([new Uint8Array(zipSync(entries))], "bundle.zip")]
        : files,
    );
    expect(result.bundle).toEqual(manifest);
    expect(await result.weights.text()).toBe("detector");
    expect(result.history).toEqual({ epochs: [], runId: "external" });
    expect((await readModelBundle(files.slice(0, 2))).history).toBeUndefined();
  },
);
test("an enclosing directory keeps related bundle files together", async () => {
  const archive = zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([name, bytes]) => [`export/${name}`, bytes]),
    ),
  );
  const result = await readModelBundle([
    new File([new Uint8Array(archive)], "export.zip"),
  ]);
  expect(result.bundle).toEqual(manifest);
});
test("invalid bundle selections fail before an upload can be reserved", async () => {
  for (const selection of [
    [files[0]!],
    [...files, files[0]!],
    [files[0]!, new File(["bad"], "weights.pt")],
    [new File(["{"], "bundle.json"), files[1]!],
    [...files.slice(0, 2), new File(["[]"], "history.json")],
  ])
    await expect(readModelBundle(selection)).rejects.toThrow();
});

test("the browser registers the prepared upload and its history only after a matching PUT receipt", async () => {
  const model = { id: "seed-model", classes: ["seed"] };
  const uploadId = "upload-test";
  const uploadPath = "/api/agent/model-uploads/upload-test/weights";
  const at = "2026-01-01T00:00:00Z";
  const reserved = spyOn(
    modelFunctions,
    "prepareModelUpload",
  ).mockResolvedValue({
    uploadId,
    uploadPath,
    expiresAt: at,
  });
  const transferred = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ uploadId }),
  );
  const registered = spyOn(
    modelFunctions,
    "registerUploadedModel",
  ).mockResolvedValue({
    id: "version-test",
    modelId: model.id,
    classes: manifest.classes,
    createdAt: at,
    retiredAt: null,
    source: {
      kind: "import",
      bundleDigest: "c".repeat(64),
      provenance: manifest.provenance,
    },
    artifact: {
      kind: "ultralytics",
      weights: manifest.weights,
      digest: manifest.weights.digest,
      training: manifest.training,
      inference: manifest.inference,
      validation: manifest.validation,
    },
  });
  try {
    const stages: string[] = [];
    const version = await importModelBundle(model, files, (s) =>
      stages.push(s),
    );
    expect(version.id).toBe("version-test");
    expect(stages).toEqual(["reading", "uploading", "registering"]);
    expect(reserved).toHaveBeenCalledWith({
      data: { model: model.id, bundle: manifest },
    });
    expect(transferred).toHaveBeenCalledWith(
      uploadPath,
      expect.objectContaining({ method: "PUT", body: files[1] }),
    );
    expect(registered).toHaveBeenCalledWith({
      data: { uploadId, history: { runId: "external", epochs: [] } },
    });
    transferred.mockResolvedValue(Response.json({ uploadId: "other" }));
    await expect(importModelBundle(model, files, () => {})).rejects.toThrow();
    expect(registered).toHaveBeenCalledTimes(1);
    await expect(
      importModelBundle({ ...model, classes: ["other"] }, files, () => {}),
    ).rejects.toThrow();
    expect(reserved).toHaveBeenCalledTimes(2);
  } finally {
    registered.mockRestore();
    transferred.mockRestore();
    reserved.mockRestore();
  }
});
