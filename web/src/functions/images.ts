import { createServerFn } from "@tanstack/react-start";

import { dishOverrideSchema } from "../domain/images/coverage";
import { imageRefSchema } from "../domain/images/schema";
import {
  clearImageUnclear,
  kickImageAnalysis,
  markImageUnclear,
  resetImageDishOverride as resetOverride,
  setImageDishOverride as setOverride,
} from "../server/images/public";
import { invalidateActiveDishInference } from "../server/inference/public";
import { transaction } from "../server/infra/db/client";

export const setImageDishOverride = createServerFn({ method: "POST" })
  .validator(imageRefSchema.extend({ override: dishOverrideSchema }))
  .handler(({ data }) =>
    transaction(async (db) => {
      await setOverride(data, db);
      await invalidateActiveDishInference(data.digest, db);
    }),
  );
export const resetImageDishOverride = createServerFn({ method: "POST" })
  .validator(imageRefSchema)
  .handler(async ({ data }) => {
    await transaction(async (db) => {
      await resetOverride(data, db);
      await invalidateActiveDishInference(data.digest, db);
    });
    kickImageAnalysis();
  });

export const createUnclearMark = createServerFn({ method: "POST" })
  .validator(imageRefSchema)
  .handler(({ data }) => markImageUnclear(data));

export const removeUnclearMark = createServerFn({ method: "POST" })
  .validator(imageRefSchema)
  .handler(({ data }) => clearImageUnclear(data));
