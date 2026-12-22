import { z } from "zod";

import { defineCommand } from "../commands";
import { inferenceTargetSchema } from "./assignments";

export const inferenceCommands = {
  retryTask: defineCommand({
    name: "retry-inference-task",
    scopes: ["models"],
    destructive: true,
    input: inferenceTargetSchema,
    output: z.null(),
  }),
};
