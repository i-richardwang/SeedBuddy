import { z } from "zod";

import recipe from "../../../../src/seedctl/contracts/dish-recipe.json";
import { canonicalJson } from "../../lib/json/canonical";
import { sha256Hex } from "../../lib/sha256";
import type { ImageFrame, ImageRectangle } from "./geometry";
import { imageRefSchema } from "./schema";

export const dishRecipeSchema = z.strictObject({
  thumbnailLongEdge: z.number().int().positive(),
  sigma: z.number().positive(),
  dp: z.number().positive(),
  edgeThreshold: z.number().positive(),
  centerThreshold: z.number().positive(),
  minRadiusFraction: z.number().positive().max(0.5),
  maxRadiusFraction: z.number().positive().max(0.5),
  radiusPreference: z.number().nonnegative(),
  coverageMargin: z.number().nonnegative().max(1),
  radiusTolerancePixels: z.number().nonnegative(),
});
export const DISH_GEOMETRY = Object.freeze(dishRecipeSchema.parse(recipe));

export function dishThumbnail(frame: Pick<ImageFrame, "width" | "height">) {
  const scale = Math.min(
    1,
    DISH_GEOMETRY.thumbnailLongEdge / Math.max(frame.width, frame.height),
  );
  return {
    scale,
    width: Math.max(1, Math.round(frame.width * scale)),
    height: Math.max(1, Math.round(frame.height * scale)),
  };
}

export const dishCircleSchema = z.strictObject({
  x: z.number().finite().nonnegative(),
  y: z.number().finite().nonnegative(),
  radius: z.number().finite().positive(),
});
export type DishCircle = z.infer<typeof dishCircleSchema>;

export const dishOverrideSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("full") }),
  z.strictObject({ kind: z.literal("dish"), circle: dishCircleSchema }),
]);
export type DishOverride = z.infer<typeof dishOverrideSchema>;
export const dishOverrideRequestSchema = imageRefSchema.extend({
  override: dishOverrideSchema,
});
export const dishStateSchema = z.strictObject({
  circle: dishCircleSchema.nullable(),
  source: z.enum(["auto", "manual"]),
  status: z.enum(["detected", "absent", "pending", "manual", "disabled"]),
});
export type DishState = z.infer<typeof dishStateSchema>;

// Dish circle with fractional radius margin; frozen per run, snapshot, or task.
export const imageCoverageSchema = z.strictObject({
  kind: z.literal("dish"),
  circle: dishCircleSchema,
  margin: z.number().finite().nonnegative().max(1),
});
export type ImageCoverage = z.infer<typeof imageCoverageSchema>;

export const FULL_FRAMING = "full";
/**
 * Identifies the part of an image a detection reads, so two detections are comparable
 * only under equal keys. Stored keys depend on this exact form, `coverageMargin` included:
 * changing either needs a migration that recomputes them.
 */
export function framingDigest(coverage: ImageCoverage | null): string {
  return coverage
    ? sha256Hex(new TextEncoder().encode(canonicalJson(coverage)))
    : FULL_FRAMING;
}

export function dishCoverage(
  frame: Pick<ImageFrame, "width" | "height">,
  value: unknown,
): ImageCoverage | null {
  const parsed = dishCircleSchema.safeParse(value);
  if (!parsed.success) return null;
  const { x, y, radius } = parsed.data;
  const { scale, width, height } = dishThumbnail(frame);
  const short = Math.min(width, height);
  if (
    x >= frame.width ||
    y >= frame.height ||
    radius <
      (Math.floor(short * DISH_GEOMETRY.minRadiusFraction) -
        DISH_GEOMETRY.radiusTolerancePixels) /
        scale ||
    radius >
      (Math.floor(short * DISH_GEOMETRY.maxRadiusFraction) +
        DISH_GEOMETRY.radiusTolerancePixels) /
        scale
  )
    return null;
  return {
    kind: "dish",
    circle: parsed.data,
    margin: DISH_GEOMETRY.coverageMargin,
  };
}

// Inclusive of tangent boundary tiles.
export function intersectsCoverage(
  rectangle: ImageRectangle,
  coverage: ImageCoverage | null,
): boolean {
  if (!coverage) return true;
  const { circle, margin } = coverage;
  const x = Math.max(
    rectangle.x,
    Math.min(circle.x, rectangle.x + rectangle.width),
  );
  const y = Math.max(
    rectangle.y,
    Math.min(circle.y, rectangle.y + rectangle.height),
  );
  return Math.hypot(x - circle.x, y - circle.y) <= circle.radius * (1 + margin);
}

// circle === null means analysis completed with no dish found (distinct from unavailable analysis).
export interface DishAnalysis {
  recipe: string;
  circle: DishCircle | null;
}

export function coverageWindow(
  { circle, margin }: ImageCoverage,
  { width, height }: Pick<ImageFrame, "width" | "height">,
): ImageRectangle {
  const reach = circle.radius * (1 + margin);
  const x = Math.max(0, Math.floor(circle.x - reach));
  const y = Math.max(0, Math.floor(circle.y - reach));
  const right = Math.min(width, Math.ceil(circle.x + reach));
  const bottom = Math.min(height, Math.ceil(circle.y + reach));
  if (right <= x || bottom <= y)
    throw new RangeError("Dish coverage lies outside the image");
  return { x, y, width: right - x, height: bottom - y };
}
