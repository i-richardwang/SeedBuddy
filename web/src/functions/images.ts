import { createServerFn } from "@tanstack/react-start";

import { dishOverrideSchema } from "../domain/images/coverage";
import { imageRefSchema } from "../domain/images/schema";
import {
  clearImageUnclear,
  markImageUnclear,
  resetImageDishOverride as resetOverride,
  setImageDishOverride as setOverride,
} from "../server/images/public";

export const setImageDishOverride = createServerFn({ method: "POST" })
  .validator(imageRefSchema.extend({ override: dishOverrideSchema }))
  .handler(({ data }) => setOverride(data));
export const resetImageDishOverride = createServerFn({ method: "POST" })
  .validator(imageRefSchema)
  .handler(({ data }) => resetOverride(data));

export const createUnclearMark = createServerFn({ method: "POST" })
  .validator(imageRefSchema)
  .handler(({ data }) => markImageUnclear(data));

export const removeUnclearMark = createServerFn({ method: "POST" })
  .validator(imageRefSchema)
  .handler(({ data }) => clearImageUnclear(data));
