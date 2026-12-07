import { z } from "zod";

import nanoManifest from "../../../../configs/yolo26/yolo26n-whole-v1.recipe.json";
import nativePatchManifest from "../../../../configs/yolo26/yolo26s-native-patch-v1.recipe.json";
import tiledManifest from "../../../../configs/yolo26/yolo26s-tiled-3072-v1.recipe.json";
import smallManifest from "../../../../configs/yolo26/yolo26s-whole-2048-v1.recipe.json";
import type { TrainingOverrides } from "./parameters";
import { type TrainingRecipe, trainingRecipeSchema } from "./schema";

export const YOLO26N_WHOLE_RECIPE = trainingRecipeSchema.parse(nanoManifest);

const YOLO26S_WHOLE_RECIPE = trainingRecipeSchema.parse(smallManifest);

const YOLO26S_TILED_RECIPE = trainingRecipeSchema.parse(tiledManifest);

const YOLO26S_NATIVE_PATCH_RECIPE =
  trainingRecipeSchema.parse(nativePatchManifest);

/** Versioned templates. Runs carry a resolved copy of their selected recipe. */
export const TRAINING_PRESETS = [
  { id: "yolo26n-whole-v1", recipe: YOLO26N_WHOLE_RECIPE },
  {
    id: "yolo26s-whole-2048-v1",
    recipe: YOLO26S_WHOLE_RECIPE,
  },
  {
    id: "yolo26s-tiled-3072-v1",
    recipe: YOLO26S_TILED_RECIPE,
  },
  {
    id: "yolo26s-native-patch-v1",
    recipe: YOLO26S_NATIVE_PATCH_RECIPE,
  },
] as const;

export type TrainingPreset = (typeof TRAINING_PRESETS)[number];
export type TrainingPresetId = TrainingPreset["id"];
export const DEFAULT_TRAINING_PRESET_ID: TrainingPresetId = "yolo26n-whole-v1";
export const trainingPresetIdSchema = z.enum(
  TRAINING_PRESETS.map((preset) => preset.id),
);

export function resolveTrainingRecipe(
  presetId: TrainingPresetId,
  overrides: TrainingOverrides,
): TrainingRecipe {
  const preset = TRAINING_PRESETS.find(
    (candidate) => candidate.id === presetId,
  )!;
  // Strip explicit undefined values so they do not overwrite preset defaults.
  const defined = Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined),
  );
  return trainingRecipeSchema.parse({
    ...preset.recipe,
    parameters: Object.fromEntries(
      Object.entries({ ...preset.recipe.parameters, ...defined }).filter(
        ([, value]) => value !== null,
      ),
    ),
  });
}
