import { type Unzipped, unzip } from "fflate";
import type { ZodType } from "zod";

import {
  modelBundleSchema,
  modelUploadRefSchema,
} from "../../domain/models/bundle";
import { classesAmong } from "../../domain/models/classes";
import type { Model } from "../../domain/models/schema";
import {
  MAX_MODEL_ARTIFACT_REQUEST_BYTES,
  MAX_MODEL_MANIFEST_BYTES,
  MAX_MODEL_WEIGHTS_BYTES,
} from "../../domain/models/transfer";
import { historyBatchSchema } from "../../domain/training/history";
import {
  prepareModelUpload,
  registerUploadedModel,
} from "../../functions/models";
import { parseHttpJson } from "../../lib/http/json";
import { m } from "../../paraglide/messages";
import { formatList } from "../../ui/lists";

const limits = new Map([
  ["bundle.json", MAX_MODEL_MANIFEST_BYTES],
  ["weights.pt", MAX_MODEL_WEIGHTS_BYTES],
  ["history.json", MAX_MODEL_MANIFEST_BYTES],
]);
async function parseDocument<T>(file: Blob, name: string, schema: ZodType<T>) {
  try {
    return schema.parse(JSON.parse(await file.text()));
  } catch (error) {
    throw new Error(
      m.version_import_document_error({
        name,
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

export async function readModelBundle(selection: File[]) {
  const parts = new Map<string, Blob>();
  const seen = new Set<string>();
  const validate = (name: string, size: number) => {
    const limit = limits.get(name);
    if (!limit || seen.has(name) || size === 0 || size > limit)
      throw new Error(m.version_import_invalid_file({ name }));
    seen.add(name);
  };
  const [first] = selection;
  if (selection.length === 1 && first?.name.toLowerCase().endsWith(".zip")) {
    if (first.size > MAX_MODEL_ARTIFACT_REQUEST_BYTES)
      throw new Error(m.version_import_invalid_file({ name: first.name }));
    const bytes = new Uint8Array(await first.arrayBuffer());
    let directory: string | undefined;
    const archive = await new Promise<Unzipped>((resolve, reject) => {
      unzip(
        bytes,
        {
          filter: ({ name: path, originalSize }) => {
            const start = path.lastIndexOf("/") + 1;
            const name = path.slice(start);
            if (!limits.has(name)) return false;
            const prefix = path.slice(0, start);
            if (directory !== undefined && directory !== prefix)
              throw new Error(m.version_import_invalid_file({ name: path }));
            directory = prefix;
            validate(name, originalSize);
            return true;
          },
        },
        (error, files) => (error ? reject(error) : resolve(files)),
      );
    });
    for (const [path, data] of Object.entries(archive))
      parts.set(
        path.slice(path.lastIndexOf("/") + 1),
        new Blob([data as Uint8Array<ArrayBuffer>]),
      );
  } else {
    for (const file of selection) {
      validate(file.name, file.size);
      parts.set(file.name, file);
    }
  }
  const manifest = parts.get("bundle.json"),
    weights = parts.get("weights.pt"),
    historyFile = parts.get("history.json");
  if (!manifest || !weights) throw new Error(m.version_import_files());
  const bundle = await parseDocument(
    manifest,
    "bundle.json",
    modelBundleSchema,
  );
  const history = historyFile
    ? await parseDocument(historyFile, "history.json", historyBatchSchema)
    : undefined;
  if (weights.size !== bundle.weights.bytes)
    throw new Error(m.version_import_invalid_file({ name: "weights.pt" }));
  return { bundle, weights, history };
}
export async function importModelBundle(
  model: Pick<Model, "id" | "classes">,
  files: File[],
  onStage: (stage: "reading" | "uploading" | "registering") => void,
) {
  onStage("reading");
  const { bundle, weights, history } = await readModelBundle(files);
  if (!classesAmong(bundle.classes, model.classes))
    throw new Error(
      m.version_import_classes({ classes: formatList(model.classes) }),
    );
  const { uploadId, uploadPath } = await prepareModelUpload({
    data: { model: model.id, bundle },
  });
  onStage("uploading");
  const response = await fetch(uploadPath, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body: weights,
    redirect: "error",
  });
  const receipt = parseHttpJson(
    await response.text(),
    response.status,
    modelUploadRefSchema,
  );
  if (receipt.uploadId !== uploadId)
    throw new Error(m.version_import_receipt());
  onStage("registering");
  return registerUploadedModel({ data: { uploadId, history } });
}
