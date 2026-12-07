import { expect, test } from "bun:test";

import { trainingOverridesSchema } from "./parameters";
import {
  DEFAULT_TRAINING_PRESET_ID,
  resolveTrainingRecipe,
  TRAINING_PRESETS,
  trainingPresetIdSchema,
} from "./recipes";

test("presets resolve independent recipes with explicit accumulation settings", () => {
  const nano = resolveTrainingRecipe(DEFAULT_TRAINING_PRESET_ID, {});
  expect(nano.parameters.nbs).toBe(64);
  const small = resolveTrainingRecipe("yolo26s-whole-2048-v1", {});
  expect(small.baseModel.reference).toBe("yolo26s.pt");
  expect(small.parameters).toMatchObject({
    imgsz: 2048,
    batch: 1,
    nbs: 8,
    warmup_epochs: 0,
    patience: 0,
    epochs: 50,
  });
  small.parameters.batch = 2;
  expect(
    resolveTrainingRecipe("yolo26s-whole-2048-v1", {}).parameters.batch,
  ).toBe(1);
  expect(TRAINING_PRESETS.map((preset) => preset.id)).toHaveLength(4);
  const nativePatch = resolveTrainingRecipe("yolo26s-native-patch-v1", {});
  expect(nativePatch.parameters).toMatchObject({
    imgsz: 4608,
    tile: 640,
    batch: 16,
    nbs: 32,
    patches_per_image: 6,
    foreground_sampling: 0.85,
    rot90: true,
    agnostic_nms: true,
    val_interval: 3,
  });
});

test("a tiled preset states the resolution and the tiles it reads through", () => {
  const tiled = resolveTrainingRecipe("yolo26s-tiled-3072-v1", {});
  expect(tiled.parameters).toMatchObject({ imgsz: 3072, tile: 1536 });
  expect(
    resolveTrainingRecipe("yolo26s-tiled-3072-v1", { tile: 1024 }).parameters
      .tile,
  ).toBe(1024);
  expect(
    resolveTrainingRecipe("yolo26s-whole-2048-v1", {}).parameters.tile,
  ).toBeUndefined();
  expect(
    resolveTrainingRecipe("yolo26s-whole-2048-v1", { tile: 1024 }).parameters
      .tile,
  ).toBe(1024);
  expect(() =>
    resolveTrainingRecipe("yolo26s-tiled-3072-v1", { tile: 1000 }),
  ).toThrow();
});

test("only supplied editable values override a preset", () => {
  const recipe = resolveTrainingRecipe("yolo26s-whole-2048-v1", {
    batch: 2,
    nbs: 16,
    warmup_epochs: 1,
    epochs: undefined,
  });
  expect(recipe.parameters).toMatchObject({
    batch: 2,
    nbs: 16,
    warmup_epochs: 1,
    epochs: 50,
    imgsz: 2048,
  });
  expect(() => trainingPresetIdSchema.parse("unknown")).toThrow();
  for (const overrides of [
    { batch: 0 },
    { nbs: 0 },
    { nbs: 1.5 },
    { nbs: 1025 },
    { warmup_epochs: 11 },
    { optimizer: "auto" },
    { baseModel: {} },
    { runtime: {} },
  ]) {
    expect(() => trainingOverridesSchema.parse(overrides)).toThrow();
  }
});

test("high-resolution recipes accept stride-aligned sizes up to 6144", () => {
  for (const imgsz of [2560, 3072, 4608, 6144]) {
    expect(
      resolveTrainingRecipe("yolo26s-whole-2048-v1", { imgsz }).parameters
        .imgsz,
    ).toBe(imgsz);
  }
  for (const imgsz of [2561, 6176]) {
    expect(() =>
      resolveTrainingRecipe("yolo26s-whole-2048-v1", { imgsz }),
    ).toThrow();
  }
});

test("a null tile disables tiled training while omission inherits the preset", () => {
  expect(
    resolveTrainingRecipe("yolo26s-tiled-3072-v1", {}).parameters.tile,
  ).toBe(1536);
  expect(
    resolveTrainingRecipe("yolo26s-tiled-3072-v1", { tile: null }).parameters,
  ).not.toHaveProperty("tile");
});
