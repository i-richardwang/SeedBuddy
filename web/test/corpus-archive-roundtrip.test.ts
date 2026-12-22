import { expect, spyOn, test } from "bun:test";

import type { CorpusManifest } from "../src/domain/corpus/manifest";
import { importCorpusArchive } from "../src/features/corpus/import-archive";
import * as actions from "../src/functions/corpus";
import {
  corpusArchive,
  createModelTag,
  deleteModelTag,
  importCorpus,
  listModelTags,
} from "../src/server/corpus/public";
import { createModel } from "../src/server/models/public";

test("the ZIP importer preserves a tag named after its model alongside the full corpus", async () => {
  const { id: model } = await createModel({
    id: "zip-roundtrip",
    name: "ZIP roundtrip",
    classes: ["seed"],
  });
  const original = await createModelTag({ model, tagName: model });
  const subset = await new Response(
    (await corpusArchive(model, original.id)).archive,
  ).blob();
  const full = await new Response((await corpusArchive(model)).archive).blob();
  await deleteModelTag({ model, tagId: original.id });

  const endpoints: {
    importCorpusManifest: (input: {
      data: CorpusManifest;
    }) => ReturnType<typeof importCorpus>;
  } = actions;
  const action = spyOn(endpoints, "importCorpusManifest").mockImplementation(
    ({ data }) => importCorpus(data),
  );
  try {
    const tagged = await importCorpusArchive(subset, model, () => {});
    expect(tagged).toEqual({ modelId: model, tagId: expect.any(String) });
    expect(await importCorpusArchive(full, model, () => {})).toEqual({
      modelId: model,
      tagId: null,
    });
    expect(await listModelTags(model)).toEqual([
      { id: tagged.tagId!, name: model },
    ]);
  } finally {
    action.mockRestore();
  }
});
