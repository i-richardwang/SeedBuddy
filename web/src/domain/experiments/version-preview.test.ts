import { expect, test } from "bun:test";

import type { Tally } from "../models/classes";
import type { ExperimentRecords, Unit } from "./read-model";
import {
  counted,
  event,
  observation,
  photograph,
  records,
  sameDay,
} from "./testing";
import { versionPreview } from "./version-preview";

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

const preview = (
  tallies: Record<string, Tally>,
  overrides: Partial<ExperimentRecords> = {},
  classes = ["ungerminated", "germinated"],
) =>
  versionPreview(
    { ...base, ...overrides },
    { classes, tallies: new Map(Object.entries(tallies)) },
  );

test("only the photographs the version has read are read again", () => {
  expect(preview({ [at("a", grown)]: tally(3, 7) })).toEqual({
    rateKind: "rate",
    cells: { changed: 1, lost: 0, gained: 0 },
    meanShift: { count: 1, rate: expect.closeTo(0.1, 6) },
  });
  expect(preview({ [at("a", grown)]: tally(5, 5) })).toMatchObject({
    cells: { changed: 0, lost: 0, gained: 0 },
    meanShift: { count: 0, rate: 0 },
  });
});

test("a baseline day read differently moves the rates that divide by it", () => {
  expect(preview({ [at("a", sown)]: tally(20, 0) })).toMatchObject({
    cells: { changed: 0, lost: 0, gained: 0 },
    meanShift: { count: 0, rate: expect.closeTo(0.125, 6) },
  });
});

test("a version without a counted class loses the readings, and one that adds it gains them", () => {
  const partial = preview({ [at("a", grown)]: { ungerminated: 5 } }, {}, [
    "ungerminated",
  ]);
  expect(partial).toMatchObject({
    cells: { changed: 0, lost: 1, gained: 0 },
    // Only B is left in the mean.
    meanShift: { count: 1 },
  });

  const unread = base.images.map((image) => ({
    ...image,
    detectionTally: { ungerminated: 10 },
    detectionClasses: ["ungerminated"],
  }));
  expect(
    preview({ [at("a", grown)]: tally(5, 5) }, { images: unread }),
  ).toMatchObject({
    cells: { changed: 0, lost: 0, gained: 1 },
    // No mean stood before, so none has moved.
    meanShift: { count: null, rate: null },
  });
});

test("confirmed annotations, manual counts and cells left out of the results do not move", () => {
  const tallies = { [at("a", grown)]: tally(0, 10) };
  const still = {
    cells: { changed: 0, lost: 0, gained: 0 },
    meanShift: { count: 0 },
  };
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
    meanShift: { rate: expect.closeTo(0.125, 6) },
  });
});
