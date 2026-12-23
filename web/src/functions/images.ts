import { createServerFn } from "@tanstack/react-start";

import { imageCommands } from "../domain/images/commands";
import { dishOverrideRequestSchema } from "../domain/images/coverage";
import { imageRefSchema } from "../domain/images/schema";
import { clearUnclearMark } from "../server/corpus/public";
import {
  markImageUnclear,
  resetImageDishOverride as resetOverride,
  setImageDishOverride as setOverride,
} from "../server/images/public";
import { signedIn } from "./access";

export const setImageDishOverride = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(dishOverrideRequestSchema)
  .handler(({ data }) => setOverride(data));
export const resetImageDishOverride = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(imageRefSchema)
  .handler(({ data }) => resetOverride(data));

export const createUnclearMark = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(imageCommands.markUnclear.input)
  .handler(({ data }) => markImageUnclear(data));

export const removeUnclearMark = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(imageCommands.clearUnclear.input)
  .handler(({ data }) => clearUnclearMark(data));
