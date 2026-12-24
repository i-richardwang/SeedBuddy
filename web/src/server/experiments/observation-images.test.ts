import { randomUUID } from "node:crypto";

import { describe, expect, test } from "bun:test";

import {
  ExperimentObservationImageConflictError,
  ObservationImageConflictError,
  UnitNotFoundError,
} from "../../domain/experiments/errors";
import { discardCancelledRuns } from "../annotation-runs/public";
import { collectImages } from "../images/collection";
import { imageBlobKey } from "../images/keys";
import { blobExists } from "../infra/blobs/store";
import { addInboxPhoto, listInboxPhotos } from "../photos/public";
import { experimentObservationImageDetail } from "../queries/experiment-observation-image-detail";
import { experimentRecordsDetail } from "../queries/experiment-records-detail";
import { signInAs } from "../testing/auth";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  placePhotos,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest, storeTexts } from "../testing/images";
import {
  seedDetectionResult,
  seedInferenceTaskFailure,
} from "../testing/inference";
import { trainedVersion } from "../testing/models";
import { ultralyticsWorker as worker } from "../testing/workers";
import {
  assignObservationImages,
  recordObservation,
  retryObservationImageAnalysis,
  unassignObservationImage,
} from "./observation-images";
import { createObservation } from "./observations";

test("image assignment rejects duplicate units and reused images", async () => {
  const version = await trainedVersion("exp-assignment");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Image assignment",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const day14 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  const [first, other] = await storeTexts(["f-a1", "f-a2"]);

  await expect(
    placePhotos({
      experiment: experiment.id,
      observation: day7.id,
      images: [
        {
          unit: units.get("A-1")!,
          digest: first!,
          filename: "one.jpg",
        },
        {
          unit: units.get("A-1")!,
          digest: other!,
          filename: "two.jpg",
        },
      ],
    }),
  ).rejects.toThrow(ObservationImageConflictError);
  await expect(
    placePhotos({
      experiment: experiment.id,
      observation: day7.id,
      images: [
        {
          unit: units.get("A-1")!,
          digest: first!,
          filename: "one.jpg",
        },
        {
          unit: units.get("A-2")!,
          digest: first!,
          filename: "two.jpg",
        },
      ],
    }),
  ).rejects.toThrow(ObservationImageConflictError);
  await expect(
    placePhotos({
      experiment: experiment.id,
      observation: day7.id,
      images: [
        {
          unit: randomUUID(),
          digest: first!,
          filename: "one.jpg",
        },
      ],
    }),
  ).rejects.toThrow(UnitNotFoundError);

  const assigned = await placePhotos({
    experiment: experiment.id,
    observation: day7.id,
    images: [
      {
        unit: units.get("A-1")!,
        digest: first!,
        filename: "IMG_0413.jpg",
      },
    ],
  });
  expect([assigned.assigned, assigned.observation.id]).toEqual([1, day7.id]);

  try {
    await placePhotos({
      experiment: experiment.id,
      observation: day14.id,
      images: [
        {
          unit: units.get("A-2")!,
          digest: first!,
          filename: "reuse.jpg",
        },
      ],
    });
    throw new Error("Expected reused image to be rejected");
  } catch (error) {
    expect(error).toBeInstanceOf(ExperimentObservationImageConflictError);
    expect((error as ExperimentObservationImageConflictError).images).toEqual([
      {
        digest: first!,
        filename: "IMG_0413.jpg",
        unit: "A-1",
        observedOn: "2026-08-08",
      },
    ]);
  }
  expect((await experimentRecordsDetail(experiment.id))?.images).toHaveLength(
    1,
  );
});

test("a filled cell can be given a different image", async () => {
  const version = await trainedVersion("exp-replace");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Replace image",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const [first, other, third] = await storeTexts(["r-a1", "r-a2", "r-a3"]);

  await placePhotos({
    experiment: experiment.id,
    observation: day7.id,
    images: [
      {
        unit: units.get("A-1")!,
        digest: first!,
        filename: "first.jpg",
      },
      {
        unit: units.get("A-2")!,
        digest: other!,
        filename: "other.jpg",
      },
    ],
  });

  await expect(
    placePhotos({
      experiment: experiment.id,
      observation: day7.id,
      images: [
        {
          unit: units.get("A-1")!,
          digest: other!,
          filename: "stolen.jpg",
        },
      ],
    }),
  ).rejects.toThrow(ExperimentObservationImageConflictError);

  expect(
    (
      await placePhotos({
        experiment: experiment.id,
        observation: day7.id,
        images: [
          {
            unit: units.get("A-1")!,
            digest: third!,
            filename: "third.jpg",
          },
        ],
      })
    ).assigned,
  ).toBe(1);

  const records = await experimentRecordsDetail(experiment.id);
  const byUnit = new Map(records!.images.map((image) => [image.unit, image]));
  expect(byUnit.get(units.get("A-1")!)?.digest).toBe(third);
  expect(byUnit.get(units.get("A-1")!)?.filename).toBe("third.jpg");
  expect(byUnit.get(units.get("A-2")!)?.digest).toBe(other);
  expect(await blobExists(imageBlobKey(first!))).toBeTrue();

  await placePhotos({
    experiment: experiment.id,
    observation: day7.id,
    images: [
      {
        unit: units.get("A-2")!,
        digest: first!,
        filename: "moved.jpg",
      },
    ],
  });
  const after = await experimentRecordsDetail(experiment.id);
  const afterByUnit = new Map(
    after!.images.map((image) => [image.unit, image]),
  );
  expect(afterByUnit.get(units.get("A-1")!)?.digest).toBe(third);
  expect(afterByUnit.get(units.get("A-2")!)?.digest).toBe(first);
});

test("an assignment can be unassigned and the image given to another unit", async () => {
  const version = await trainedVersion("exp-unassign");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Refile",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const [first, other] = await storeTexts(["w-a1", "w-a2"]);
  await placePhotos({
    experiment: experiment.id,
    observation: day7.id,
    images: [
      {
        unit: units.get("A-1")!,
        digest: first!,
        filename: "A-1.jpg",
      },
      {
        unit: units.get("A-2")!,
        digest: other!,
        filename: "A-2.jpg",
      },
    ],
  });
  const after = (await experimentRecordsDetail(experiment.id))!;
  const unitCodes = new Map(after.units.map((unit) => [unit.id, unit.code]));
  const images = new Map(
    after.images.map((image) => [unitCodes.get(image.unit)!, image.id]),
  );

  await expect(
    placePhotos({
      experiment: experiment.id,
      observation: day7.id,
      images: [
        {
          unit: units.get("A-2")!,
          digest: first!,
          filename: "A-1.jpg",
        },
      ],
    }),
  ).rejects.toThrow(ExperimentObservationImageConflictError);

  await unassignObservationImage({
    experiment: experiment.id,
    observationImage: images.get("A-2")!,
  });
  await unassignObservationImage({
    experiment: experiment.id,
    observationImage: images.get("A-1")!,
  });
  await placePhotos({
    experiment: experiment.id,
    observation: day7.id,
    images: [
      {
        unit: units.get("A-2")!,
        digest: first!,
        filename: "A-1.jpg",
      },
    ],
  });

  const records = await experimentRecordsDetail(experiment.id);
  expect(records?.images.map((image) => image.unit)).toEqual([
    units.get("A-2")!,
  ]);
  expect(await blobExists(imageBlobKey(await imageDigest("w-a2")))).toBeTrue();
});

test("analyzes images for the observation's model and exposes tallies", async () => {
  const version = await trainedVersion("exp-metrics");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Metrics",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "D", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day7.id, units, {
    "D-1": "c-d1",
    "D-2": "c-d2",
  });
  const d1 = await imageDigest("c-d1");
  const d2 = await imageDigest("c-d2");

  const stateOf = async (digest: string) =>
    (await experimentRecordsDetail(experiment.id))?.images.find(
      (image) => image.digest === digest,
    )?.state;
  expect([await stateOf(d1), await stateOf(d2)]).toEqual([
    "pending",
    "pending",
  ]);

  await seedDetectionResult(
    { versionId: version.id, digest: d1 },
    countedImageResult(version, d1, 3),
    worker,
  );
  await seedInferenceTaskFailure(
    { versionId: version.id, digest: d2 },
    "no unit found",
  );
  const records = await experimentRecordsDetail(experiment.id);
  const codes = new Map(records!.units.map((unit) => [unit.id, unit.code]));
  expect(
    records?.images
      .map((image) => [
        codes.get(image.unit)!,
        image.state,
        image.detectionTally,
        image.error,
      ])
      .sort(),
  ).toEqual([
    ["D-1", "analyzed", { ungerminated: 3 }, null],
    ["D-2", "failed", null, "no unit found"],
  ]);

  const after = (await experimentRecordsDetail(experiment.id))!;
  const unitCodes = new Map(after.units.map((unit) => [unit.id, unit.code]));
  const images = new Map(
    after.images.map((image) => [unitCodes.get(image.unit)!, image.id]),
  );
  const failed = {
    experiment: experiment.id,
    observationImage: images.get("D-2")!,
  };
  await retryObservationImageAnalysis(failed);
  expect(await stateOf(d2)).toBe("pending");
  expect((await experimentObservationImageDetail(failed))?.failure).toBeNull();
  expect(
    (await experimentObservationImageDetail(failed))?.observation.observedOn,
  ).toBe("2026-08-08");
  expect((await experimentObservationImageDetail(failed))?.unit.code).toBe(
    "D-2",
  );
  expect(
    (
      await experimentObservationImageDetail({
        experiment: experiment.id,
        observationImage: images.get("D-1")!,
      })
    )?.review.detection?.instances,
  ).toHaveLength(3);
});

test("an observation day is recorded with its photographs, or not at all", async () => {
  const version = await trainedVersion("exp-record");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Record",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const [first, second] = await storeTexts(["record-a1", "record-a2"]);

  const day = await recordObservation({
    experiment: experiment.id,
    observedOn: "2026-08-07",
    note: "",
    images: [
      {
        unit: units.get("A-1")!,
        digest: first!,
        filename: "A-1.jpg",
        replaces: null,
      },
      {
        unit: units.get("A-2")!,
        digest: second!,
        filename: "A-2.jpg",
        replaces: null,
      },
    ],
  });
  expect(day.hasRecords).toBeTrue();
  const records = await experimentRecordsDetail(experiment.id);
  expect(records?.observations.map((item) => item.id)).toEqual([day.id]);
  expect(records?.images.map((image) => image.observation)).toEqual([
    day.id,
    day.id,
  ]);

  await expect(
    recordObservation({
      experiment: experiment.id,
      observedOn: "2026-08-14",
      note: "",
      images: [
        {
          unit: units.get("A-1")!,
          digest: first!,
          filename: "A-1.jpg",
          replaces: null,
        },
      ],
    }),
  ).rejects.toThrow(ExperimentObservationImageConflictError);
  expect(
    (await experimentRecordsDetail(experiment.id))?.observations,
    "a refused photograph leaves no empty day behind",
  ).toHaveLength(1);
});

describe("a photograph names the one it replaces", () => {
  async function photographed(name: string) {
    const experiment = await createExperiment({
      name,
      inoculatedOn: INOCULATED,
      treatments: [{ name: "A", replicates: 3 }],
    });
    const units = await unitsOf(experiment.id);
    const day = await createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-08",
      note: "",
    });
    const [first, second, third] = await storeTexts(
      [1, 2, 3].map((shot) => `${name} ${shot}`),
    );
    const photo = (code: string, digest: string, replaces: string | null) => ({
      unit: units.get(code)!,
      digest,
      filename: `${digest.slice(0, 6)}.jpg`,
      replaces,
    });
    return {
      units,
      first: first!,
      second: second!,
      third: third!,
      photo,
      place: (images: ReturnType<typeof photo>[], owner?: string) =>
        assignObservationImages(
          { experiment: experiment.id, observation: day.id, images },
          undefined,
          owner,
        ),
      held: async () => {
        const { images } = (await experimentRecordsDetail(experiment.id))!;
        const codeOf = new Map([...units].map(([code, id]) => [id, code]));
        return Object.fromEntries(
          images.map(({ unit, digest }) => [codeOf.get(unit)!, digest]),
        );
      },
    };
  }
  const member = async () => (await signInAs("member")).user.id;
  const inboxOf = async (owner: string) =>
    (await listInboxPhotos(owner)).map(({ digest }) => digest);

  test("of two photos for one empty unit, one is kept and the other refused, which stays with whoever sent it", async () => {
    const { units, first, second, photo, place, held } =
      await photographed("One empty unit");
    const senders = await Promise.all(
      [first, second].map(async (digest) => {
        const owner = await member();
        await addInboxPhoto(owner, { digest, filename: "sent.jpg" });
        return { owner, digest };
      }),
    );
    const outcomes = await Promise.allSettled(
      senders.map(({ owner, digest }) =>
        place([photo("A-1", digest, null)], owner),
      ),
    );
    expect(outcomes.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const lost = outcomes.findIndex(({ status }) => status === "rejected");
    const refused = (outcomes[lost] as PromiseRejectedResult).reason;
    expect(refused).toBeInstanceOf(ObservationImageConflictError);
    expect((refused as ObservationImageConflictError).details).toEqual({
      overtaken: [{ id: units.get("A-1")!, code: "A-1" }],
    });
    expect((refused as Error).message).toContain(`A-1 (${units.get("A-1")!})`);
    const [kept, sent] = [senders[1 - lost]!, senders[lost]!];
    expect(await held()).toEqual({ "A-1": kept.digest });
    expect(await inboxOf(kept.owner)).toEqual([]);
    expect(await inboxOf(sent.owner)).toEqual([sent.digest]);
    expect(await blobExists(imageBlobKey(sent.digest))).toBeTrue();
  });

  test("a page that has fallen behind replaces nothing, for any of its units", async () => {
    const { units, first, second, third, photo, place, held } =
      await photographed("Outdated page");
    await place([photo("A-1", first, null)]);
    await place([photo("A-1", second, first)]);
    for (const seen of [null, first]) {
      const refused = await place([
        photo("A-2", first, null),
        photo("A-1", third, seen),
      ]).catch((error: unknown) => error);
      expect((refused as ObservationImageConflictError).details).toEqual({
        overtaken: [{ id: units.get("A-1")!, code: "A-1" }],
      });
    }
    // Nor does it bring back a photo that was removed meanwhile.
    await expect(place([photo("A-3", third, first)])).rejects.toThrow(
      ObservationImageConflictError,
    );
    expect(await held()).toEqual({ "A-1": second });
  });

  test("the photo replaced returns to the inbox of whoever replaced it, and is kept", async () => {
    const { first, second, third, photo, place, held } =
      await photographed("Replaced");
    const owner = await member();
    await place([photo("A-1", first, null), photo("A-2", second, null)], owner);
    expect(await inboxOf(owner)).toEqual([]);
    await place([photo("A-1", third, first)], owner);
    expect(await held()).toEqual({ "A-1": third, "A-2": second });
    expect(await inboxOf(owner)).toEqual([first]);
    const later = new Date(Date.now() + 25 * 3600000);
    expect(await collectImages(discardCancelledRuns, later)).not.toContain(
      first,
    );
  });

  test("photos that trade places within one request stay out of the inbox", async () => {
    const { first, second, photo, place, held } = await photographed("Swapped");
    const owner = await member();
    await place([photo("A-1", first, null), photo("A-2", second, null)], owner);
    await place(
      [photo("A-1", second, first), photo("A-2", first, second)],
      owner,
    );
    expect(await held()).toEqual({ "A-1": second, "A-2": first });
    expect(await inboxOf(owner)).toEqual([]);
  });
});
