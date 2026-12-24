import { expect, test } from "bun:test";

import type { Tally } from "../models/classes";
import type { ExperimentRecords, Unit } from "./read-model";
import { experimentResult } from "./result";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  records,
  sameDay,
} from "./testing";
import { missingClasses, readBy, versionPreview } from "./version-preview";

const [sown, grown] = [observation(1), observation(2)];
const treatment = {
  id: "control",
  name: "Control",
  factor: null,
  note: "",
  position: 1,
};
const unit = (id: string, overrides: Partial<Unit> = {}): Unit => ({
  id,
  code: id.toUpperCase(),
  treatment: treatment.id,
  events: [],
  baseline: null,
  initialCount: null,
  ...overrides,
});
const tally = (ungerminated: number, germinated: number) => ({
  ungerminated,
  germinated,
});
const read = (ungerminated: number, germinated: number) => ({
  detectionTally: tally(ungerminated, germinated),
});

const base = records({
  treatments: [treatment],
  units: [unit("a"), unit("b")],
  observations: [sown, grown],
  images: [
    photograph("a", sown, read(10, 0)),
    photograph("b", sown, read(10, 0)),
    photograph("a", grown, read(5, 5)),
    photograph("b", grown, read(3, 7)),
  ],
});
const at = (id: string, day: typeof sown) => photograph(id, day).id;

const CANDIDATE = "seeds.v2";

const preview = (
  tallies: Record<string, Tally>,
  overrides: Partial<ExperimentRecords> = {},
  classes = ["ungerminated", "germinated"],
) => {
  const current = { ...base, ...overrides };
  const read = new Map(
    Object.entries(tallies).map(([image, tally]) => [
      image,
      { tally, framingDigest: "full" },
    ]),
  );
  return versionPreview(
    experimentResult(current),
    experimentResult(readBy(current, { version: CANDIDATE, classes, read })),
  );
};
const NOTHING = {
  changed: 0,
  lost: 0,
  gained: 0,
  meanShift: 0,
  meansLost: 0,
  meansGained: 0,
};

test("only the photographs the version has read are read again", () => {
  expect(preview({ [at("a", grown)]: tally(3, 7) })).toEqual({
    rateKind: "rate",
    count: { ...NOTHING, changed: 1, meanShift: 1 },
    rate: { ...NOTHING, changed: 1, meanShift: expect.closeTo(0.1, 6) },
  });
  expect(preview({ [at("a", grown)]: tally(5, 5) })).toEqual({
    rateKind: "rate",
    count: NOTHING,
    rate: NOTHING,
  });
});

test("a baseline day read differently moves the rates that divide by it", () => {
  expect(preview({ [at("a", sown)]: tally(20, 0) })).toMatchObject({
    count: NOTHING,
    rate: { ...NOTHING, changed: 1, meanShift: expect.closeTo(0.125, 6) },
  });
});

test("a version without the counted class loses counts, and one that adds it gains them", () => {
  expect(
    preview({ [at("a", grown)]: { ungerminated: 5 } }, {}, ["ungerminated"]),
  ).toMatchObject({
    // Only B is left in the mean.
    count: { ...NOTHING, lost: 1, meanShift: 1 },
    rate: { lost: 1 },
  });

  const unread = base.images.map((image) => ({
    ...image,
    detectionTally: { ungerminated: 10 },
    detectionClasses: ["ungerminated"],
  }));
  expect(
    preview({ [at("a", grown)]: tally(5, 5) }, { images: unread }),
  ).toMatchObject({
    // No mean stood before, so none has moved. That is not the same as no change.
    count: { ...NOTHING, gained: 1, meanShift: null, meansGained: 1 },
    rate: { ...NOTHING, meanShift: null },
  });
});

test("a version that cannot find a denominator class loses every rate while the counts stand", () => {
  const all = Object.fromEntries(
    base.images.map((image) => [
      image.id,
      { germinated: image.detectionTally!.germinated! },
    ]),
  );
  const { count, rate } = preview(all, {}, ["germinated"]);
  expect(count).toEqual(NOTHING);
  expect(rate).toEqual({
    changed: 0,
    lost: 2,
    gained: 0,
    meanShift: null,
    meansLost: 1,
    meansGained: 0,
  });
  // Known from the classes alone, before the version has read anything.
  expect(missingClasses(measuredDay(), ["germinated"])).toEqual([
    "ungerminated",
  ]);
  expect(missingClasses(sameDay(), ["ungerminated"])).toEqual(["germinated"]);
  expect(missingClasses(fixedCount(50), ["germinated"])).toEqual([]);
});

test("confirmed annotations, manual counts and cells left out of the results do not move", () => {
  const tallies = { [at("a", grown)]: tally(0, 10) };
  const still = { count: NOTHING, rate: NOTHING };
  expect(
    preview(tallies, {
      images: base.images.map((image) => ({
        ...image,
        annotationTally: image.detectionTally,
      })),
    }),
  ).toMatchObject(still);
  expect(
    preview(tallies, { manualReadings: [counted("a", grown, tally(5, 5))] }),
  ).toMatchObject(still);
  expect(
    preview(tallies, {
      units: [unit("a", { events: [event("contaminated", grown)] }), unit("b")],
    }),
  ).toMatchObject(still);
});

test("the preview names the kind of rate it moves", () => {
  expect(
    preview(
      { [at("a", grown)]: tally(5, 15) },
      { experiment: { ...base.experiment, measurement: sameDay() } },
    ),
  ).toMatchObject({
    rateKind: "visible_proportion",
    rate: { meanShift: expect.closeTo(0.125, 6) },
  });
});
