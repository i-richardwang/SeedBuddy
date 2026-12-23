import { expect, test } from "bun:test";

import { listModelTags } from "../corpus/public";
import { addModelSamples } from "../corpus/samples";
import { createObservation } from "../experiments/observations";
import { assignObservationImages } from "../experiments/public";
import { createModel } from "../models/public";
import { experimentRecordsDetail } from "../queries/public";
import { observeImagesForModel } from "../testing/experiments";
import { storeTexts } from "../testing/images";
import { findImages } from "./find-images";

test("a person's filename or page link finds the image, once per model, with every place it is seen", async () => {
  const model = await createModel({
    id: "find-image-model",
    name: "Find",
    classes: ["seed"],
  });
  const observed = await observeImagesForModel(
    "find-images",
    ["find-image-a", "find-image-b"],
    model.id,
  );
  const { experiment } = observed;
  const records = (await experimentRecordsDetail(experiment.id))!;
  const unit = records.units.find((item) => item.code === "Test-1")!.id;
  const later = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  const [laterDigest] = await storeTexts(["find-image-c"]);
  await assignObservationImages({
    experiment: experiment.id,
    observation: later.id,
    images: [{ unit, digest: laterDigest!, filename: "FIND-IMAGE-C.JPG" }],
  });
  await addModelSamples({
    model: model.id,
    tagName: "find-image-set",
    images: [observed.images[0]!],
  });
  const [first] = observed.digests;
  const ref = (digest: string) => ({ digest, modelId: model.id });

  expect(await findImages("FIND-IMAGE-A")).toEqual([
    {
      ref: ref(first!),
      filename: "find-image-a.jpg",
      places: [
        { experiment: "find-images", unit: "Test-1", observedOn: "2026-08-08" },
        { model: model.id },
      ],
    },
  ]);
  const page = `http://localhost:3000/experiments/${experiment.id}/${unit}`;
  const [tag] = await listModelTags(model.id);
  const linked = `${page}?observation=${observed.observation.id}`;
  expect(await findImages(linked, model.id, tag!.id)).toEqual(
    await findImages("FIND-IMAGE-A"),
  );
  expect(await findImages(linked, model.id, crypto.randomUUID())).toEqual([]);
  expect(await findImages(page, model.id, tag!.id)).toEqual([]);
  const digests = async (image: string) =>
    (await findImages(image)).map((found) => found.ref.digest);
  expect(await digests(page)).toEqual([laterDigest!]);
  expect(
    await digests(`${page}?observation=${observed.observation.id}`),
  ).toEqual([first!]);
  expect(await findImages(`/models/${model.id}/images/${first}`)).toEqual([
    {
      ref: ref(first!),
      filename: "find-image-a.jpg",
      places: [
        { experiment: "find-images", unit: "Test-1", observedOn: "2026-08-08" },
        { model: model.id },
      ],
    },
  ]);
  expect(
    await findImages(
      `/models/${model.id}/images/${laterDigest}?show=detection`,
    ),
  ).toEqual([
    {
      ref: ref(laterDigest!),
      filename: "FIND-IMAGE-C.JPG",
      places: [
        { experiment: "find-images", unit: "Test-1", observedOn: "2026-08-15" },
      ],
    },
  ]);
  const [loose] = await storeTexts(["unplaced-photo"]);
  const looseUrl = `/models/${model.id}/images/${loose}`;
  expect(await findImages(looseUrl)).toEqual([
    { ref: ref(loose!), filename: loose, places: [] },
  ]);
  expect(await findImages(looseUrl, "missing-model")).toEqual([]);
  expect(await findImages(looseUrl, model.id, crypto.randomUUID())).toEqual([]);
  await addModelSamples({
    model: model.id,
    images: [{ digest: loose!, filename: "corpus-only.jpg" }],
  });
  expect(await findImages(looseUrl)).toEqual([
    {
      ref: ref(loose!),
      filename: "corpus-only.jpg",
      places: [{ model: model.id }],
    },
  ]);
  expect(await findImages("find-images")).toEqual([]);
});
