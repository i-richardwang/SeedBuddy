import "./image-analysis-runtime";
import { setTimeout as sleep } from "node:timers/promises";

import { expireStaleAnnotationRuns } from "../src/server/annotation-runs/public";
import { bootstrap } from "../src/server/bootstrap";
import { reconcileCorpora } from "../src/server/corpus/public";
import { refreshImageAnalysis } from "../src/server/images/public";
import { maintainInferenceTasks } from "../src/server/inference/public";
import { closeDatabase } from "../src/server/infra/db/client";
import {
  collectionReport,
  collectUnreferencedBlobs,
} from "../src/server/maintenance/collection";

bootstrap();

const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());
process.once("SIGINT", () => stop.abort());
const RETRY_INTERVAL_MS = 60 * 1000;

async function repeat(
  name: string,
  interval: number,
  work: () => Promise<void>,
): Promise<void> {
  while (!stop.signal.aborted) {
    let delay = interval;
    try {
      await work();
    } catch (error) {
      delay = Math.max(interval, RETRY_INTERVAL_MS);
      console.error(`${name} failed`, error);
    }
    try {
      await sleep(delay, undefined, { signal: stop.signal });
    } catch (error) {
      if (!stop.signal.aborted) throw error;
    }
  }
}

try {
  await Promise.all([
    repeat("Inference tasks", 10 * 1000, async () => {
      const expired = await maintainInferenceTasks();
      if (expired) console.log(`Recovered ${expired} inference attempt(s)`);
    }),
    repeat("Annotation runs", 5 * 60_000, async () => {
      const expired = await expireStaleAnnotationRuns();
      if (expired) console.log(`Expired ${expired} idle annotation run(s)`);
    }),
    repeat("Model samples", 60 * 1000, async () => {
      const added = await reconcileCorpora();
      if (added) console.log(`Synced ${added} sample(s) from experiments`);
    }),
    repeat("Blob collection", 60 * 60 * 1000, async () => {
      console.log(collectionReport(await collectUnreferencedBlobs()));
    }),
    repeat("Image analysis", 10 * 1000, async () => {
      for (let batch = 0; batch < 5 && !stop.signal.aborted; batch++) {
        const result = await refreshImageAnalysis({
          limit: 20,
          signal: stop.signal,
        });
        if (result.examined) console.log("Image analysis", result);
        if (result.examined < 20) break;
      }
    }),
  ]);
} finally {
  await closeDatabase();
}
