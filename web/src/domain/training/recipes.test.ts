import { expect, test } from "bun:test";

import vectors from "../../../../tests/fixtures/contracts/training-recipe-vectors.json";
import { coverageWindow } from "../images/coverage";
import {
  corpusTrainingProfile,
  DEFAULT_TRAINING_PRESET_ID,
  resolveTrainingRecipe,
  TRAINING_PLAN,
  trainingPresetIdSchema,
} from "./recipes";
import { trainingRecipeSchema } from "./schema";

test("only the train split contributes, using clipped dish dimensions", () => {
  const coverage = {
    kind: "dish",
    circle: { x: 5, y: 100, radius: 49.5 },
    margin: 0.1,
  } as const;
  const frame = { width: 4000, height: 2000 };
  expect(coverageWindow(coverage, frame)).toEqual({
    x: 0,
    y: 45,
    width: 60,
    height: 110,
  });
  expect(
    corpusTrainingProfile([
      { ...frame, split: "train", coverage },
      { ...frame, split: "train", coverage: null },
      { ...frame, split: "val", coverage: null },
    ]),
  ).toEqual({ trainImages: 2, medianFrameLongEdge: 2055 });
  expect(() =>
    coverageWindow(
      { ...coverage, circle: { x: 6000, y: 5000, radius: 50 } },
      frame,
    ),
  ).toThrow(/outside the image/);
  expect(corpusTrainingProfile([])).toEqual({
    trainImages: 0,
    medianFrameLongEdge: null,
  });
});

test("standard and fast compile independent copies with adaptive micro-batches", () => {
  expect(DEFAULT_TRAINING_PRESET_ID).toBe("standard");
  expect(trainingPresetIdSchema.options).toEqual(["standard", "fast"]);
  for (const id of trainingPresetIdSchema.options) {
    const { recipe } = TRAINING_PLAN.presets[id];
    const compiled = resolveTrainingRecipe(id, {});
    expect(compiled).toEqual(recipe);
    expect(compiled.parameters.batch).toBeUndefined();
    expect(compiled.parameters.erasing).toBe(0);
    compiled.parameters.batch = 2;
    expect(recipe.parameters.batch).toBeUndefined();
  }
});

test("training budgets use resolved geometry, nominal batch and both epoch limits", () => {
  const compile = (n: number, edge: number) =>
    resolveTrainingRecipe(
      "standard",
      {},
      { trainImages: n, medianFrameLongEdge: edge },
    ).parameters;
  expect(compile(100, 1057)).toMatchObject({
    imgsz: 1088,
    tile: 800,
    epochs: 64,
  });
  expect(compile(1, 9000)).toMatchObject({ imgsz: 4096, epochs: 80 });
  expect(compile(500, 1200).epochs).toBe(30);
  expect(compile(100, 180)).toMatchObject({ imgsz: 640, epochs: 80 });
  for (const key of ["tile", "patches_per_image", "foreground_sampling"])
    expect(compile(100, 800)).not.toHaveProperty(key);
  expect(
    resolveTrainingRecipe(
      "fast",
      {},
      { trainImages: 160, medianFrameLongEdge: 2000 },
    ).parameters.epochs,
  ).toBe(20);
});

test("explicit values win, null clears optional keys, and zero is preserved", () => {
  const profile = { trainImages: 100, medianFrameLongEdge: 380 };
  const p = resolveTrainingRecipe(
    "standard",
    { imgsz: 2048, tile: 640, epochs: 7, nbs: null, batch: 2, erasing: 0 },
    profile,
  ).parameters;
  expect(p).toMatchObject({
    imgsz: 2048,
    tile: 640,
    epochs: 7,
    batch: 2,
    erasing: 0,
  });
  expect(p).not.toHaveProperty("nbs");
  for (const tile of [null, 2048, 4096]) {
    const whole = resolveTrainingRecipe(
      "fast",
      { imgsz: 2048, tile, batch: null, erasing: null },
      profile,
    ).parameters;
    for (const key of [
      "tile",
      "patches_per_image",
      "foreground_sampling",
      "batch",
      "erasing",
    ])
      expect(whole).not.toHaveProperty(key);
  }
  expect(() => resolveTrainingRecipe("standard", { tile: 1000 })).toThrow();
  expect(() => resolveTrainingRecipe("standard", { imgsz: 6176 })).toThrow();
});

test.each(vectors)(
  "matches the vector shared with seedctl: $name",
  ({ preset, overrides, profile, recipe }) => {
    expect(
      resolveTrainingRecipe(
        trainingPresetIdSchema.parse(preset),
        overrides,
        profile,
      ),
    ).toStrictEqual(trainingRecipeSchema.parse(recipe));
  },
);
