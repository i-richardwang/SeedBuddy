import { createServerFn } from "@tanstack/react-start";

import { corpusManifestSchema } from "../domain/corpus/manifest";
import {
  addSamplesSchema,
  createTagSchema,
  renameTagSchema,
  sampleSelectionSchema,
  splitSchema,
  tagRefSchema,
  tagSelectionSchema,
} from "../domain/corpus/schema";
import { modelRefSchema } from "../domain/models/schema";
import * as corpus from "../server/corpus/public";
import { requireAccount } from "./access";
export const getModelTags = createServerFn({ method: "GET" })
  .validator(modelRefSchema)
  .handler(({ data }) => corpus.listModelTags(data.model));
export const importCorpusManifest = createServerFn({ method: "POST" })
  .validator(corpusManifestSchema)
  .handler(async ({ data }) =>
    corpus.importCorpus(data, false, (await requireAccount()).id),
  );
export const addModelSamples = createServerFn({ method: "POST" })
  .validator(addSamplesSchema)
  .handler(async ({ data }) =>
    corpus.addModelSamples(data, undefined, (await requireAccount()).id),
  );
export const removeModelSamples = createServerFn({ method: "POST" })
  .validator(sampleSelectionSchema)
  .handler(({ data }) => corpus.removeModelSamples(data));
export const setSampleSplit = createServerFn({ method: "POST" })
  .validator(splitSchema)
  .handler(({ data }) => corpus.setSampleSplit(data));
export const createModelTag = createServerFn({ method: "POST" })
  .validator(createTagSchema)
  .handler(({ data }) => corpus.createModelTag(data));
export const renameModelTag = createServerFn({ method: "POST" })
  .validator(renameTagSchema)
  .handler(({ data }) => corpus.renameModelTag(data));
export const deleteModelTag = createServerFn({ method: "POST" })
  .validator(tagRefSchema)
  .handler(({ data }) => corpus.deleteModelTag(data));
export const attachTag = createServerFn({ method: "POST" })
  .validator(tagSelectionSchema)
  .handler(({ data }) => corpus.tagModelSamples(data, true));
export const detachTag = createServerFn({ method: "POST" })
  .validator(tagSelectionSchema)
  .handler(({ data }) => corpus.tagModelSamples(data, false));

export const setSamplesSplit = createServerFn({ method: "POST" })
  .validator(sampleSelectionSchema.extend({ split: splitSchema.shape.split }))
  .handler(({ data }) => corpus.setSamplesSplit(data));
