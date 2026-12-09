import { z } from "zod";

import {
  TRAINING_SIZE_STEP,
  type TrainingOverrides,
  type TrainingParameters,
  trainingOverridesSchema,
  trainingParametersSchema,
} from "../../domain/training/parameters";
import { m } from "../../paraglide/messages";
import { parameterLabel } from "./labels";

interface ParameterGroup {
  key: string;
  title: () => string;
  parameters: (keyof TrainingParameters)[];
}

export const PARAMETER_GROUPS = [
  {
    key: "training",
    title: m.parameter_group_training,
    parameters: [
      "epochs",
      "patience",
      "batch",
      "imgsz",
      "tile",
      "patches_per_image",
      "foreground_sampling",
      "optimizer",
      "lr0",
      "cos_lr",
      "warmup_epochs",
      "nbs",
    ],
  },
  {
    key: "augmentation",
    title: m.parameter_group_augmentation,
    parameters: [
      "mosaic",
      "close_mosaic",
      "mixup",
      "copy_paste",
      "erasing",
      "scale",
      "degrees",
      "rot90",
      "flipud",
      "fliplr",
      "translate",
      "hsv_h",
      "hsv_s",
      "hsv_v",
    ],
  },
  {
    key: "validation",
    title: m.parameter_group_validation,
    parameters: [
      "max_det",
      "agnostic_nms",
      "val_interval",
      "seed",
      "deterministic",
    ],
  },
] satisfies [ParameterGroup, ...ParameterGroup[]];

export interface ParameterField {
  key: keyof TrainingOverrides;
  label: () => string;
  min: number;
  max: number;
  step: number;
  advanced: boolean;
  clearValue: null | undefined;
  help?: () => string;
}

// Derive numeric bounds from the Zod schema; only step/help UI metadata is defined here.
const properties = z.toJSONSchema(trainingParametersSchema).properties!;
const FIELD_OPTIONS = {
  epochs: { step: 1, advanced: false },
  imgsz: {
    step: TRAINING_SIZE_STEP,
    advanced: false,
    help: m.parameter_imgsz_help,
  },
  tile: {
    step: TRAINING_SIZE_STEP,
    advanced: false,
    help: m.parameter_tile_help,
  },
  batch: { step: 1, advanced: false },
  patience: { step: 1, advanced: false, help: m.parameter_patience_help },
  lr0: { step: 0.00001, advanced: false },
  erasing: { step: 0.05, advanced: true },
  warmup_epochs: { step: 0.1, advanced: true },
  nbs: { step: 1, advanced: true, help: m.parameter_nbs_help },
} satisfies Record<
  keyof TrainingOverrides,
  Pick<ParameterField, "step" | "advanced" | "help">
>;
export const PARAMETER_FIELDS: ParameterField[] = (
  Object.keys(FIELD_OPTIONS) as Array<keyof TrainingOverrides>
).map((key) => {
  const property = properties[key]!;
  if (
    typeof property === "boolean" ||
    property.minimum === undefined ||
    property.maximum === undefined
  )
    throw new Error(`Training field ${key} requires numeric bounds`);
  return {
    key,
    label: () => parameterLabel(key),
    clearValue: trainingOverridesSchema.shape[key].safeParse(null).success
      ? null
      : undefined,
    min: property.minimum,
    max: property.maximum,
    ...FIELD_OPTIONS[key],
  };
});
