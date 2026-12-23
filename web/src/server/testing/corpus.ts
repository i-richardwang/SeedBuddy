import { instancesFromDetection } from "../../domain/annotation/detection";
import type { ModelTag } from "../../domain/corpus/schema";
import type { Tally } from "../../domain/models/classes";
import type { ModelVersion } from "../../domain/models/schema";
import { storeAnnotation } from "../annotations/documents";
import {
  addModelSamples,
  createModelTag,
  listModelTags,
  setSampleSplit,
} from "../corpus/public";
import { database } from "../infra/db/client";
import { trainingSnapshotImages } from "../infra/db/schema";
import { type ObservedImages, observeImages } from "./experiments";
import {
  countedInstances,
  FIXTURE_EDGE,
  imageDigest,
  resultFor,
  storeTexts,
} from "./images";
import { seedDetectionResult } from "./inference";
import { readAnnotation } from "./records";

interface SeededCorpus extends ObservedImages {
  tag: ModelTag;
}

export async function observeSamples(
  tagName: string,
  contents: string[],
  version?: ModelVersion,
): Promise<SeededCorpus> {
  const observation = await observeImages(
    `${tagName} images`,
    contents,
    version,
  );
  const model = observation.version.modelId;
  const tag =
    (await listModelTags(model)).find((t) => t.name === tagName) ??
    (await createModelTag({ model, tagName: tagName }));
  await addModelSamples({
    model,
    tagIds: [tag.id],
    images: observation.images,
  });
  return { ...observation, tag };
}

export async function reviewedCorpus(
  tagName: string,
  contents: string[],
  version?: ModelVersion,
): Promise<SeededCorpus> {
  const seeded = await observeSamples(tagName, contents, version);
  for (const content of contents) {
    const ref = {
      digest: await imageDigest(content),
      modelId: seeded.version.modelId,
    };
    if (await readAnnotation(ref)) continue;
    const result = await resultFor(seeded.version, content);
    await seedDetectionResult(
      { digest: ref.digest, versionId: seeded.version.id },
      result,
      { runtime: result.producer.runtime },
    );
    await storeAnnotation(
      ref,
      instancesFromDetection(result),
      null,
      "reviewer",
      { kind: "save", complete: true },
    );
  }
  return seeded;
}

export async function snapshotImages(
  version: ModelVersion,
  images: { content: string; split: "train" | "val"; reviewed: Tally }[],
): Promise<string[]> {
  if (version.source.kind !== "training_run") {
    throw new Error(`${version.id} was not trained`);
  }
  const { snapshotId } = version.source;
  const digests = await storeTexts(images.map((image) => image.content));
  for (const [index, photo] of images.entries()) {
    const digest = digests[index]!;
    await addModelSamples({
      model: version.modelId,
      images: [{ digest, filename: `${photo.content}.jpg` }],
    });
    await setSampleSplit({
      model: version.modelId,
      digest,
      split: photo.split,
    });
    await storeAnnotation(
      { modelId: version.modelId, digest },
      countedInstances(photo.reviewed),
      null,
      "reviewer",
      { kind: "save", complete: true },
    );
  }
  await (await database()).insert(trainingSnapshotImages).values(
    images.map((image, index) => ({
      snapshotId,
      modelId: version.modelId,
      imageId: digests[index]!,
      split: image.split,
      annotation: {
        schemaVersion: 1 as const,
        image: {
          digest: digests[index]!,
          width: FIXTURE_EDGE,
          height: FIXTURE_EDGE,
        },
        instances: countedInstances(image.reviewed),
      },
    })),
  );
  return digests;
}
