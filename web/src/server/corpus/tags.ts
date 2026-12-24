import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray } from "drizzle-orm";

import {
  CorpusNotFoundError,
  TagConflictError,
} from "../../domain/corpus/errors";
import type {
  CreateTag,
  RenameTag,
  TagRef,
  TagSelection,
} from "../../domain/corpus/schema";
import {
  database,
  type Executor,
  inTransaction,
  operationTime,
  queryBatches,
  single,
} from "../infra/db/client";
import { refusingUnique } from "../infra/db/errors";
import {
  modelSampleTagItems as items,
  modelSamples,
  modelSampleTags as tags,
} from "../infra/db/schema";
import { lockCorpus } from "../models/public";

export async function listModelTags(model: string, db?: Executor) {
  return (db ?? (await database()))
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.modelId, model))
    .orderBy(asc(tags.name));
}
export async function resolveTags(model: string, ids: string[], db: Executor) {
  if (!ids.length) return [];
  const selected = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.modelId, model), inArray(tags.id, ids)))
    .orderBy(tags.name);
  if (selected.length !== new Set(ids).size)
    throw new CorpusNotFoundError("Unknown tag for this model");
  return selected;
}
function uniqueName<T>(name: string, write: () => Promise<T>) {
  return refusingUnique(
    "model_sample_tags_name",
    () => new TagConflictError(`Tag already exists: ${name}`),
    write,
  );
}
export function createModelTag({ model, tagName }: CreateTag, db?: Executor) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    return insertModelTag(model, tagName, await operationTime(db), db);
  });
}
export async function insertModelTag(
  model: string,
  name: string,
  createdAt: Date,
  db: Executor,
) {
  return single(
    await uniqueName(name, () =>
      db
        .insert(tags)
        .values({ modelId: model, id: randomUUID(), name, createdAt })
        .returning({ id: tags.id, name: tags.name }),
    ),
    "model_sample_tags",
  );
}
function tagCondition(model: string, tag: string) {
  return and(eq(tags.modelId, model), eq(tags.id, tag));
}
export function renameModelTag(
  { model, tagId, tagName }: RenameTag,
  db?: Executor,
) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    const [row] = await uniqueName(tagName, () =>
      db
        .update(tags)
        .set({ name: tagName })
        .where(tagCondition(model, tagId))
        .returning({ id: tags.id, name: tags.name }),
    );
    if (!row) throw new CorpusNotFoundError("Unknown tag");
    return row;
  });
}
export function deleteModelTag({ model, tagId }: TagRef, db?: Executor) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    await db.delete(tags).where(tagCondition(model, tagId));
    return null;
  });
}
export function tagModelSamples(
  { model, tagId, digests }: TagSelection,
  attach: boolean,
  db?: Executor,
) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    await resolveTags(model, [tagId], db);
    for (const batch of queryBatches([...new Set(digests)])) {
      if (!attach) {
        await db
          .delete(items)
          .where(
            and(
              eq(items.tagId, tagId),
              eq(items.modelId, model),
              inArray(items.imageId, batch),
            ),
          );
        continue;
      }
      const known = await db.$count(
        modelSamples,
        and(
          eq(modelSamples.modelId, model),
          inArray(modelSamples.imageId, batch),
        ),
      );
      if (known !== batch.length)
        throw new CorpusNotFoundError("Unknown model sample");
      await db
        .insert(items)
        .values(batch.map((imageId) => ({ modelId: model, tagId, imageId })))
        .onConflictDoNothing();
    }
    return null;
  });
}
