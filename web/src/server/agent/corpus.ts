import { z } from "zod";

import {
  addSamplesSchema,
  createTagSchema,
  renameTagSchema,
  sampleSelectionSchema,
  splitSchema,
  tagRefSchema,
  tagSchema,
  tagSelectionSchema,
} from "../../domain/corpus/schema";
import { resourceIdSchema } from "../../domain/identifiers/schema";
import { imageDigestSchema } from "../../domain/images/schema";
import { modelRefSchema } from "../../domain/models/schema";
import {
  addModelSamples,
  createModelTag,
  deleteModelTag,
  listCorpusSamples,
  listModelTags,
  removeModelSamples,
  renameModelTag,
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
      "List sample filenames, confirmed annotations, splits, historical locks and tag IDs.",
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
  command({
    scopes: ["models"],
    name: "add-model-samples",
    description:
      "Add stored photos or experiment photos to the model corpus, optionally assigning tags.",
    input: addSamplesSchema.omit({ tags: true, newTag: true }).extend({
      tagIds: addSamplesSchema.shape.tags,
      tagName: addSamplesSchema.shape.newTag,
    }),
    output: z.strictObject({ added: z.int(), existing: z.int() }),
    transaction: "operation",
    destructive: false,
    handler: (data, db, user) =>
      addModelSamples(
        { ...data, tags: data.tagIds, newTag: data.tagName },
        db,
        user,
      ),
  }),
  command({
    scopes: ["models"],
    name: "remove-model-samples",
    description: "Remove samples while preserving annotations and snapshots.",
    input: sampleSelectionSchema,
    output: z.strictObject({ removed: z.int(), absent: z.int() }),
    transaction: "operation",
    destructive: true,
    handler: (data, db) => removeModelSamples(data, db),
  }),
  command({
    scopes: ["models"],
    name: "set-sample-split",
    description:
      "Assign train or validation. Images used for training can never enter validation.",
    input: splitSchema,
    output: z.null(),
    transaction: "operation",
    destructive: true,
    handler: (data, db) => setSampleSplit(data, db),
  }),
  command({
    scopes: ["models"],
    name: "create-model-tag",
    description: "Create an empty tag on a model.",
    input: createTagSchema
      .omit({ name: true })
      .extend({ tagName: createTagSchema.shape.name }),
    output: tagSchema,
    transaction: "operation",
    destructive: false,
    handler: (data, db) => createModelTag({ ...data, name: data.tagName }, db),
  }),
  command({
    scopes: ["models"],
    name: "rename-model-tag",
    description: "Rename a tag on this model.",
    input: renameTagSchema.omit({ tag: true, name: true }).extend({
      tagId: renameTagSchema.shape.tag,
      tagName: renameTagSchema.shape.name,
    }),
    output: tagSchema,
    transaction: "operation",
    destructive: true,
    handler: (data, db) =>
      renameModelTag({ ...data, tag: data.tagId, name: data.tagName }, db),
  }),
  command({
    scopes: ["models"],
    name: "delete-model-tag",
    description:
      "Delete the tag and its assignments while keeping all samples.",
    input: tagRefSchema
      .omit({ tag: true })
      .extend({ tagId: tagRefSchema.shape.tag }),
    output: z.null(),
    transaction: "operation",
    destructive: true,
    handler: (data, db) => deleteModelTag({ ...data, tag: data.tagId }, db),
  }),
  command({
    scopes: ["models"],
    name: "tag-model-samples",
    description: "Attach a tag to selected samples.",
    input: tagSelectionSchema
      .omit({ tag: true })
      .extend({ tagId: tagSelectionSchema.shape.tag }),
    output: z.null(),
    transaction: "operation",
    destructive: false,
    handler: (data, db) =>
      tagModelSamples({ ...data, tag: data.tagId }, true, db),
  }),
  command({
    scopes: ["models"],
    name: "untag-model-samples",
    description: "Remove a tag from selected samples.",
    input: tagSelectionSchema
      .omit({ tag: true })
      .extend({ tagId: tagSelectionSchema.shape.tag }),
    output: z.null(),
    transaction: "operation",
    destructive: true,
    handler: (data, db) =>
      tagModelSamples({ ...data, tag: data.tagId }, false, db),
  }),
];
