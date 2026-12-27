import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { type ZodType, z } from "zod";

import { corpusManifestSchema } from "../src/domain/corpus/manifest";
import { detectionResultSchema } from "../src/domain/detection/schema";
import {
  dishRecipeSchema,
  imageCoverageSchema,
} from "../src/domain/images/coverage";
import { inferenceAssignmentSchema } from "../src/domain/inference/assignments";
import { inferenceFailureSchema } from "../src/domain/inference/tasks";
import { modelBundleSchema } from "../src/domain/models/bundle";
import { trainingArtifactCompletionSchema } from "../src/domain/training/artifact";
import {
  epochObservationSchema,
  historyBatchSchema,
  trainingRecordSpecSchema,
} from "../src/domain/training/history";
import { trainingOverridesSchema } from "../src/domain/training/parameters";
import { TRAINING_PLAN } from "../src/domain/training/recipes";
import {
  trainingEpochReportSchema,
  trainingRecipeSchema,
  trainingRunSchema,
  trainingSnapshotSchema,
} from "../src/domain/training/schema";
import {
  HOST_PROTOCOL,
  workerPackageSchema,
} from "../src/domain/workers/package";
import {
  WORKER_ATTEMPT_HEADER,
  WORKER_PROTOCOL,
  WORKER_PROTOCOL_HEADER,
  WORKER_SESSION_HEADER,
} from "../src/domain/workers/protocol";
import {
  workerHeartbeatReceiptSchema,
  workerHeartbeatSchema,
} from "../src/domain/workers/schema";

const OUTPUT = path.resolve(import.meta.dir, "../../src/seedctl/contracts");
const CHECK = process.argv.includes("--check");

const contracts: ReadonlyArray<[string, ZodType]> = [
  ["training-overrides", trainingOverridesSchema],
  ["image-coverage", imageCoverageSchema],
  ["worker-heartbeat", workerHeartbeatSchema],
  ["worker-heartbeat-receipt", workerHeartbeatReceiptSchema],
  ["worker-package", workerPackageSchema],
  ["training-artifact-completion", trainingArtifactCompletionSchema],
  ["model-bundle", modelBundleSchema],
  ["dish-recipe", dishRecipeSchema],
  ["corpus-manifest", corpusManifestSchema],
  ["inference-assignment", inferenceAssignmentSchema],
  ["inference-failure", inferenceFailureSchema],
  ["detection-result", detectionResultSchema],
  ["training-run", trainingRunSchema],
  ["training-history", historyBatchSchema],
  ["training-record-spec", trainingRecordSpecSchema],
  ["epoch-observation", epochObservationSchema],
  ["training-epoch-report", trainingEpochReportSchema],
  ["training-recipe", trainingRecipeSchema],
  ["training-snapshot", trainingSnapshotSchema],
];

const documents: ReadonlyArray<[string, unknown]> = [
  ["training-plan.json", TRAINING_PLAN],
  ["host-protocol.json", { hostProtocol: HOST_PROTOCOL }],
  ...contracts.map(([name, schema]): [string, unknown] => [
    `${name}.schema.json`,
    {
      $id: `https://seedbuddy.local/contracts/${name}.schema.json`,
      ...z.toJSONSchema(schema, { io: "input" }),
    },
  ]),
  [
    "worker-protocol.json",
    {
      revision: WORKER_PROTOCOL,
      header: WORKER_PROTOCOL_HEADER,
      sessionHeader: WORKER_SESSION_HEADER,
      attemptHeader: WORKER_ATTEMPT_HEADER,
    },
  ],
];

if (!CHECK) await mkdir(OUTPUT, { recursive: true });
let stale = false;
for (const [name, document] of documents) {
  const target = path.join(OUTPUT, name);
  const expected = `${JSON.stringify(document, null, 2)}\n`;
  if (!CHECK) {
    await writeFile(target, expected);
    continue;
  }
  const actual = await readFile(target, "utf8").catch(() => "");
  if (actual !== expected) {
    console.error(`${path.relative(process.cwd(), target)} is stale`);
    stale = true;
  }
}
if (stale) process.exitCode = 1;
