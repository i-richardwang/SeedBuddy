import { defineCommand } from "../commands";
import { imageRefSchema } from "./schema";
import { unclearClearedSchema, unclearMarkedSchema } from "./unclear";

export const imageCommands = {
  markUnclear: defineCommand({
    name: "mark-image-unclear",
    scopes: ["experiments"],
    destructive: true,
    idempotent: true,
    input: imageRefSchema,
    output: unclearMarkedSchema,
  }),
  clearUnclear: defineCommand({
    name: "clear-image-unclear",
    scopes: ["experiments"],
    destructive: true,
    idempotent: true,
    input: imageRefSchema,
    output: unclearClearedSchema,
  }),
};
