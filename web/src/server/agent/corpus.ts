import { z } from "zod";

import { corpusCommands } from "../../domain/corpus/commands";
import { sampleSourceStateSchema, tagSchema } from "../../domain/corpus/schema";
import { resourceIdSchema } from "../../domain/identifiers/schema";
import { imageDigestSchema } from "../../domain/images/schema";
import { modelRefSchema } from "../../domain/models/schema";
import {
  addModelSamples,
  createModelTag,
  deleteModelTag,
  listCorpusSamples,
  listModelSampleSources,
  listModelTags,
  removeModelSamples,
  renameModelTag,
  setModelSampleSource,
  setSampleSplit,
  tagModelSamples,
} from "../corpus/public";
import { findImages } from "../queries/public";
import { command, query } from "./definition";
export const corpusOperations = [
  query({
    scopes: ["models", "annotation"],
    name: "find-images",
    description:
      "Resolve an image name or workbench URL, optionally within a model and tag.",
    input: z.strictObject({
      image: z.string().min(1),
      model: resourceIdSchema.optional(),
      tagId: z.uuid().optional(),
    }),
    output: z.array(
      z.strictObject({
        ref: z.strictObject({
          digest: imageDigestSchema,
          model: resourceIdSchema,
        }),
        filename: z.string(),
        places: z.array(
          z.union([
            z.strictObject({ model: z.string() }),
            z.strictObject({
              experiment: z.string(),
              unit: z.string(),
              observedOn: z.string(),
            }),
          ]),
        ),
      }),
    ),
    handler: async ({ image, model, tagId }) =>
      (await findImages(image, model, tagId)).map(({ ref, ...image }) => ({
        ...image,
        ref: { model: ref.modelId, digest: ref.digest },
      })),
  }),
  query({
    scopes: ["models", "annotation"],
    name: "list-model-tags",
    description: "List tags on one model.",
    input: modelRefSchema,
    output: z.array(tagSchema),
    handler: ({ model }) => listModelTags(model),
  }),
  query({
    scopes: ["models", "annotation"],
    name: "list-model-samples",
    description:
      "List sample filenames, confirmed annotations, splits, historical locks and tag IDs. `splitLocked` means the model has trained on the sample's culture dish.",
    input: modelRefSchema.extend({ tagId: z.uuid().optional() }),
    output: z.array(
      z.strictObject({
        digest: imageDigestSchema,
        filename: z.string(),
        confirmed: z.boolean(),
        split: z.enum(["train", "val"]),
        splitLocked: z.boolean(),
        tags: z.array(z.uuid()),
      }),
    ),
    handler: ({ model, tagId }) =>
      listCorpusSamples(model, tagId ? [tagId] : []),
  }),
  query({
    scopes: ["models"],
    name: "list-model-sample-sources",
    description:
      "List the model's experiments, each with whether it is a source: its confirmed, counted photos then join the corpus by themselves.",
    input: modelRefSchema,
    output: z.array(sampleSourceStateSchema),
    handler: ({ model }) => listModelSampleSources(model),
  }),
  command({
    ...corpusCommands.addSamples,
    transaction: "operation",
    description:
      "Add stored photos or experiment photos to the model corpus, optionally assigning tags.",
    handler: (data, db, user) => addModelSamples(data, db, user),
  }),
  command({
    ...corpusCommands.removeSamples,
    transaction: "operation",
    description: "Remove samples while preserving annotations and snapshots.",
    handler: (data, db) => removeModelSamples(data, db),
  }),
  command({
    ...corpusCommands.setSplit,
    transaction: "operation",
    description:
      "Assign train or validation to a sample and every other sample of its culture dish. A dish with a photo used for training can never enter validation.",
    handler: (data, db) => setSampleSplit(data, db),
  }),
  command({
    ...corpusCommands.setSource,
    transaction: "operation",
    description:
      "Make an experiment a source of its model's samples, or no longer one. The confirmed, counted photos of a source join the corpus by themselves. `added` counts those that joined at once; stopping removes none.",
    handler: (data, db) => setModelSampleSource(data, db),
  }),
  command({
    ...corpusCommands.createTag,
    transaction: "operation",
    description: "Create an empty tag on a model.",
    handler: (data, db) => createModelTag(data, db),
  }),
  command({
    ...corpusCommands.renameTag,
    transaction: "operation",
    description: "Rename a tag on this model.",
    handler: (data, db) => renameModelTag(data, db),
  }),
  command({
    ...corpusCommands.deleteTag,
    transaction: "operation",
    description:
      "Delete the tag and its assignments while keeping all samples.",
    handler: (data, db) => deleteModelTag(data, db),
  }),
  command({
    ...corpusCommands.tagSamples,
    transaction: "operation",
    description: "Attach a tag to selected samples.",
    handler: (data, db) => tagModelSamples(data, true, db),
  }),
  command({
    ...corpusCommands.untagSamples,
    transaction: "operation",
    description: "Remove a tag from selected samples.",
    handler: (data, db) => tagModelSamples(data, false, db),
  }),
];
