import { describe, expect, test } from "bun:test";

import type { ExperimentRecords, Unit } from "./read-model";
import { isSameResult, releaseDiff } from "./release-diff";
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

const [sown, grown] = [observation(1), observation(2)];
const [control, treated] = ["Control", "Treated"].map((name, index) => ({
  id: name.toLowerCase(),
  name,
  factor: null,
  note: "",
  position: index + 1,
}));

const unit = (id: string, overrides: Partial<Unit> = {}): Unit => ({
  id,
  code: id.toUpperCase(),
  treatment: control!.id,
  events: [],
  baseline: null,
  initialCount: null,
  ...overrides,
});

const REVISION = "0b6f6f0a-7d1c-4b7e-9a51-1f1f4c1d2e3f";
const read = (ungerminated: number, germinated: number) => ({
  detectionTally: { ungerminated, germinated },
});

const base = records({
  effectiveVersionId: "v1",
  treatments: [control!, treated!],
  units: [unit("a"), unit("b"), unit("c", { treatment: treated!.id })],
  observations: [sown, grown],
  images: [
    photograph("a", sown, read(10, 0)),
    photograph("b", sown, read(10, 0)),
    photograph("c", sown, read(10, 0)),
    photograph("a", grown, read(5, 5)),
    photograph("b", grown, read(3, 7)),
    photograph("c", grown, read(2, 8)),
  ],
});

const changed = (overrides: Partial<ExperimentRecords>) =>
  releaseDiff(base, { ...base, ...overrides });

const replaced = (id: string, overrides: object) =>
  base.images.map((image) =>
    image.id === id ? { ...image, ...overrides } : image,
  );

/** What changed, cell by cell. */
const kinds = (diff: ReturnType<typeof releaseDiff>) =>
  Object.fromEntries(
    diff.cells.map(({ unit, observation, kinds }) => [
      `${unit.code} ${observation.id}`,
      kinds,
    ]),
  );

test("a result does not differ from itself, whatever order it is listed in", () => {
  const diff = changed({
    units: [...base.units].reverse(),
    images: [...base.images].reverse(),
  });
  expect(isSameResult(diff)).toBe(true);
  expect(diff.rateKind).toEqual({ before: "rate", after: "rate" });
});

describe("a changed reading", () => {
  test("shows both sides, and the statistics it moves", () => {
    const manual = counted("a", grown, { ungerminated: 4, germinated: 6 });
    const diff = changed({ manualReadings: [manual] });
    expect(diff.cells).toEqual([
      {
        unit: { id: "a", code: "A" },
        observation: { id: grown.id, observedOn: grown.observedOn },
        treatment: { before: "Control", after: "Control" },
        kinds: ["count", "source"],
        before: {
          count: 5,
          denominator: 10,
          rate: 0.5,
          source: "detection",
          exclusion: null,
        },
        after: {
          count: 6,
          denominator: 10,
          rate: 0.6,
          source: "manual",
          exclusion: null,
        },
      },
    ]);
    expect(
      diff.treatments.map(({ treatment, observation, before, after }) => [
        treatment.name,
        observation.id,
        before.count?.mean,
        after.count?.mean,
      ]),
    ).toEqual([["Control", grown.id, 6, 6.5]]);
    expect(isSameResult(diff)).toBe(false);
  });

  test("moves the rates that divide by it", () => {
    const diff = changed({
      images: replaced("a-day-1", read(20, 0)),
    });
    expect(kinds(diff)).toEqual({ "A day-2": ["denominator"] });
    expect(diff.cells[0]!.after.rate).toBe(0.25);
  });

  test("read again to the same number is still another piece of evidence", () => {
    const manual = counted("a", grown, { ungerminated: 5, germinated: 5 });
    const released = { ...base, manualReadings: [manual] };
    const diff = releaseDiff(released, {
      ...released,
      manualReadings: [{ ...manual, revisionId: REVISION }],
    });
    expect(kinds(diff)).toEqual({ "A day-2": ["evidence"] });
    expect(diff.treatments).toEqual([]);
    // A corrected number is never also "the same number".
    expect(
      kinds(
        releaseDiff(released, {
          ...released,
          manualReadings: [
            {
              ...manual,
              revisionId: REVISION,
              tally: { ungerminated: 4, germinated: 6 },
            },
          ],
        }),
      ),
    ).toEqual({ "A day-2": ["count"] });
    expect(
      kinds(
        changed({
          images: replaced("b-day-2", {
            state: "reviewed",
            annotationTally: { ungerminated: 3, germinated: 7 },
            annotationRevisionId: REVISION,
          }),
        }),
      ),
    ).toEqual({ "B day-2": ["source"] });
  });

  test("another photograph is named even when it reads the same", () => {
    expect(
      kinds(
        changed({ images: replaced("a-day-2", { digest: "b".repeat(64) }) }),
      ),
    ).toEqual({ "A day-2": ["photograph"] });
  });
});

test("exclusions that appear, change and go away are told apart", () => {
  const out = (images: ExperimentRecords["images"], units = base.units) => ({
    ...base,
    images,
    units,
  });
  const unclear = out(replaced("a-day-2", { unclear: true }));
  const contaminated = out(base.images, [
    unit("a", { events: [event("contaminated", grown)] }),
    ...base.units.slice(1),
  ]);
  expect(kinds(releaseDiff(base, unclear))).toEqual({
    "A day-2": ["excluded"],
  });
  expect(kinds(releaseDiff(unclear, base))).toEqual({
    "A day-2": ["included"],
  });
  expect(kinds(releaseDiff(unclear, contaminated))).toEqual({
    "A day-2": ["exclusion"],
  });
});

test("settings that changed are given with both values", () => {
  const diff = changed({
    effectiveVersionId: "v2",
    experiment: {
      ...base.experiment,
      countsUnclear: true,
      measurement: sameDay(),
    },
  });
  expect(diff).toMatchObject({
    rateKind: { before: "rate", after: "visible_proportion" },
    measurement: { before: measuredDay(), after: sameDay() },
    countsUnclear: { before: false, after: true },
    modelVersion: { before: "v1", after: "v2" },
  });
  const counted = (initial: number) => ({
    ...base,
    experiment: { ...base.experiment, measurement: fixedCount(initial) },
  });
  expect(releaseDiff(counted(50), counted(50)).measurement).toBeNull();
  expect(releaseDiff(counted(50), counted(40)).measurement).not.toBeNull();
});

test("units, days and treatments on one side only are listed as they were there", () => {
  const next = observation(3);
  const diff = releaseDiff(base, {
    ...base,
    treatments: [control!],
    units: [unit("a", { treatment: control!.id }), unit("d")],
    observations: [sown, grown, next],
    images: [
      ...base.images.filter((image) => image.unit === "a"),
      photograph("d", next, read(1, 9)),
    ],
  });
  expect(kinds(diff)).toEqual({
    "D day-3": ["count", "source", "photograph"],
    "B day-1": ["count", "source", "photograph"],
    "B day-2": ["count", "source", "denominator", "photograph"],
    "C day-1": ["count", "source", "photograph"],
    "C day-2": ["count", "source", "denominator", "photograph"],
  });
  expect(diff.cells.find((cell) => cell.unit.id === "c")!.treatment).toEqual({
    before: "Treated",
    after: null,
  });
  expect(
    diff.treatments.map(({ treatment, observation, before, after }) => [
      treatment.name,
      observation.id,
      before.count?.n ?? 0,
      after.count?.n ?? 0,
    ]),
  ).toEqual([
    ["Control", "day-1", 2, 1],
    ["Control", "day-2", 2, 1],
    ["Control", "day-3", 0, 1],
    ["Treated", "day-1", 1, 0],
    ["Treated", "day-2", 1, 0],
  ]);
});

test("a unit moved to another treatment moves its numbers with it", () => {
  const diff = changed({
    units: [unit("a", { treatment: treated!.id }), ...base.units.slice(1)],
  });
  expect(kinds(diff)).toEqual({
    "A day-1": ["treatment"],
    "A day-2": ["treatment"],
  });
  expect(diff.cells[0]!.treatment).toEqual({
    before: "Control",
    after: "Treated",
  });
  expect(diff.treatments).toHaveLength(4);
});
