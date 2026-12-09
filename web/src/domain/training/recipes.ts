import { z } from "zod";

import fastManifest from "../../../../configs/yolo26/fast.recipe.json";
import standardManifest from "../../../../configs/yolo26/standard.recipe.json";
import { coverageWindow, type ImageCoverage } from "../images/coverage";
import {
  TRAINING_SIZE_STEP,
  type TrainingOverrides,
  type TrainingParameters,
  trainingOverridesSchema,
} from "./parameters";
import {
  type ImageSplit,
  type TrainingRecipe,
  trainingRecipeSchema,
} from "./schema";

export const STANDARD_RECIPE = trainingRecipeSchema.parse(standardManifest);
const presetDefinitions = {
  standard: {
    recipe: STANDARD_RECIPE,
    targetSteps: 3200,
    minEpochs: 30,
    maxEpochs: 80,
  },
  fast: {
    recipe: trainingRecipeSchema.parse(fastManifest),
    targetSteps: 800,
    minEpochs: 12,
    maxEpochs: 30,
  },
} as const;

export type TrainingPresetId = keyof typeof presetDefinitions;
export const DEFAULT_TRAINING_PRESET_ID = "standard" satisfies TrainingPresetId;
export const trainingPresetIdSchema = z.enum(
  Object.keys(presetDefinitions) as TrainingPresetId[],
);
export const TRAINING_PLAN = {
  defaultPreset: DEFAULT_TRAINING_PRESET_ID,
  minImageSize: 640,
  sizeStep: TRAINING_SIZE_STEP,
  defaultNominalBatch: 16,
  tiledParameters: ["tile", "patches_per_image", "foreground_sampling"],
  presets: presetDefinitions,
} as const;

export interface CorpusTrainingProfile {
  trainImages: number;
  medianFrameLongEdge: number | null;
}

export function corpusTrainingProfile(
  images: ReadonlyArray<{
    split: ImageSplit;
    width: number;
    height: number;
    coverage: ImageCoverage | null;
  }>,
): CorpusTrainingProfile {
  const edges = images
    .filter((image) => image.split === "train")
    .map((image) => {
      const frame = image.coverage
        ? coverageWindow(image.coverage, image)
        : image;
      return Math.max(frame.width, frame.height);
    })
    .sort((a, b) => a - b);
  const n = edges.length;
  return {
    trainImages: n,
    medianFrameLongEdge: n
      ? (edges[Math.floor((n - 1) / 2)]! + edges[Math.floor(n / 2)]!) / 2
      : null,
  };
}

export function resolveTrainingRecipe(
  presetId: TrainingPresetId,
  overrides: TrainingOverrides,
  profile?: CorpusTrainingProfile,
): TrainingRecipe {
  const { recipe, targetSteps, minEpochs, maxEpochs } =
    presetDefinitions[presetId];
  const parameters: TrainingParameters = { ...recipe.parameters };
  const edge = profile?.medianFrameLongEdge;
  if (edge && edge > 0 && overrides.imgsz === undefined) {
    parameters.imgsz = Math.min(
      parameters.imgsz,
      Math.max(
        TRAINING_PLAN.minImageSize,
        Math.ceil(edge / TRAINING_PLAN.sizeStep) * TRAINING_PLAN.sizeStep,
      ),
    );
  }
  for (const [name, value] of Object.entries(
    trainingOverridesSchema.parse(overrides),
  )) {
    const key = name as keyof TrainingOverrides;
    if (value === null) delete parameters[key];
    else if (value !== undefined) parameters[key] = value;
  }
  if (parameters.tile === undefined || parameters.tile >= parameters.imgsz) {
    for (const field of TRAINING_PLAN.tiledParameters) delete parameters[field];
  }
  if (profile && profile.trainImages > 0 && overrides.epochs === undefined) {
    const patches = parameters.tile
      ? (parameters.patches_per_image ??
        Math.ceil(parameters.imgsz / parameters.tile) ** 2)
      : 1;
    const steps = Math.max(
      1,
      (profile.trainImages * patches) /
        (parameters.nbs ??
          parameters.batch ??
          TRAINING_PLAN.defaultNominalBatch),
    );
    parameters.epochs = Math.min(
      maxEpochs,
      Math.max(minEpochs, Math.round(targetSteps / steps)),
    );
  }
  return trainingRecipeSchema.parse({ ...recipe, parameters });
}

/** Explicit resolution and epoch values stay fixed when the corpus changes. */
export function effectiveOverrides(
  presetId: TrainingPresetId,
  overrides: TrainingOverrides,
): TrainingOverrides {
  const defaults = presetDefinitions[presetId].recipe.parameters;
  const adjusted = { ...overrides };
  for (const key of Object.keys(adjusted) as (keyof TrainingOverrides)[]) {
    if (
      key !== "imgsz" &&
      key !== "epochs" &&
      adjusted[key] === (defaults[key] ?? null)
    )
      delete adjusted[key];
  }
  return adjusted;
}
