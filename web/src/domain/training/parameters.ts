import { z } from "zod";

const OPTIMIZERS = [
  "auto",
  "SGD",
  "Adam",
  "AdamW",
  "NAdam",
  "RAdam",
  "RMSProp",
] as const;

export const TRAINING_SIZE_STEP = 32;

const sideSchema = z.int().min(320).max(6144).multipleOf(TRAINING_SIZE_STEP);

export const trainingParametersSchema = z.strictObject({
  epochs: z.int().min(1).max(300),
  patience: z.int().min(0).max(300),
  batch: z.int().min(1).max(64).optional(),
  erasing: z.number().min(0).max(1).optional(),
  // Omission delegates accumulation to the recipe's pinned runtime.
  nbs: z.int().min(1).max(1024).optional(),
  // Long-edge target resolution in pixels.
  imgsz: sideSchema,
  // Square tile size in pixels; omitted or >= imgsz disables tiling.
  tile: sideSchema.optional(),
  // Foreground-guided tile draws per training image per epoch (tiled runs only).
  patches_per_image: z.int().min(1).max(64).optional(),
  // Probability of anchoring a training tile around an annotated object vs random background.
  foreground_sampling: z.number().min(0).max(1).optional(),
  // Exact lossless 90/180/270-degree rotation on square training tiles.
  rot90: z.boolean().optional(),
  optimizer: z.enum(OPTIMIZERS),
  lr0: z.number().min(0.00001).max(0.1),
  cos_lr: z.boolean().optional(),
  warmup_epochs: z.number().min(0).max(10),
  mosaic: z.number().min(0).max(1),
  close_mosaic: z.int().min(0).max(100).optional(),
  mixup: z.number().min(0).max(1),
  copy_paste: z.number().min(0).max(1),
  max_det: z.int().min(1).max(10000),
  agnostic_nms: z.boolean().optional(),
  val_interval: z.int().min(1).max(50).optional(),
  seed: z.int().min(0),
  deterministic: z.boolean(),
  scale: z.number().min(0).max(1).optional(),
  degrees: z.number().min(0).max(180).optional(),
  flipud: z.number().min(0).max(1).optional(),
  fliplr: z.number().min(0).max(1).optional(),
  translate: z.number().min(0).max(1).optional(),
  hsv_h: z.number().min(0).max(1).optional(),
  hsv_s: z.number().min(0).max(1).optional(),
  hsv_v: z.number().min(0).max(1).optional(),
});

export type TrainingParameters = z.infer<typeof trainingParametersSchema>;

const {
  epochs,
  imgsz,
  tile,
  batch,
  erasing,
  patience,
  lr0,
  warmup_epochs,
  nbs,
} = trainingParametersSchema.shape;
export const trainingOverridesSchema = z
  .strictObject({
    epochs,
    imgsz,
    tile: tile.nullable(),
    batch: batch.nullable(),
    erasing: erasing.nullable(),
    patience,
    lr0,
    warmup_epochs,
    nbs: nbs.nullable(),
  })
  .partial();

export type TrainingOverrides = z.infer<typeof trainingOverridesSchema>;
