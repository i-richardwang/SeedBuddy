import { inferenceTargetSchema } from "../../domain/inference/assignments";
import { inferenceCommands } from "../../domain/inference/commands";
import { inferenceTaskSchema } from "../../domain/inference/tasks";
import { readInferenceTask, retryInferenceTask } from "../inference/public";
import { command, query } from "./definition";

export const inferenceOperations = [
  query({
    scopes: ["models"],
    name: "get-inference-task",
    description:
      "Read an image/version task and its complete execution history",
    input: inferenceTargetSchema,
    output: inferenceTaskSchema.nullable(),
    handler: readInferenceTask,
  }),
  command({
    ...inferenceCommands.retryTask,
    transaction: "service",
    description:
      "Retry a terminally failed inference task with a fresh retry budget; preserves attempt history",
    handler: (target) => retryInferenceTask(target),
  }),
];
