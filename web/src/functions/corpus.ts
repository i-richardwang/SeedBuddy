import { createServerFn } from "@tanstack/react-start";

import { corpusCommands } from "../domain/corpus/commands";
import { corpusManifestSchema } from "../domain/corpus/manifest";
import { samplesSplitSchema } from "../domain/corpus/schema";
import { modelRefSchema } from "../domain/models/schema";
import * as corpus from "../server/corpus/public";
import { signedIn } from "./access";

export const getModelTags = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(modelRefSchema)
  .handler(({ data }) => corpus.listModelTags(data.model));
export const importCorpusManifest = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusManifestSchema)
  .handler(async ({ data, context }) =>
    corpus.importCorpus(data, false, context.user.id),
  );
export const addModelSamples = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.addSamples.input)
  .handler(async ({ data, context }) =>
    corpus.addModelSamples(data, undefined, context.user.id),
  );
export const removeModelSamples = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.removeSamples.input)
  .handler(({ data }) => corpus.removeModelSamples(data));
export const setSampleSplit = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.setSplit.input)
  .handler(({ data }) => corpus.setSampleSplit(data));
export const setModelSampleSource = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.setSource.input)
  .handler(({ data }) => corpus.setModelSampleSource(data));
export const createModelTag = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.createTag.input)
  .handler(({ data }) => corpus.createModelTag(data));
export const renameModelTag = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.renameTag.input)
  .handler(({ data }) => corpus.renameModelTag(data));
export const deleteModelTag = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.deleteTag.input)
  .handler(({ data }) => corpus.deleteModelTag(data));
export const attachTag = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.tagSamples.input)
  .handler(({ data }) => corpus.tagModelSamples(data, true));
export const detachTag = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(corpusCommands.untagSamples.input)
  .handler(({ data }) => corpus.tagModelSamples(data, false));

export const setSamplesSplit = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(samplesSplitSchema)
  .handler(({ data }) => corpus.setSamplesSplit(data));
