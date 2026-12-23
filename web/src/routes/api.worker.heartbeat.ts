import { createFileRoute } from "@tanstack/react-router";

import { workerHeartbeatSchema } from "../domain/workers/schema";
import {
  parseWorkerJson,
  parseWorkerSession,
  workerErrorResponse,
} from "../server/transport/http/worker";
import { recordWorkerHeartbeat } from "../server/workers/public";

export const Route = createFileRoute("/api/worker/heartbeat")({
  server: {
    handlers: {
      POST: async ({ request, context }) => {
        try {
          return Response.json(
            await recordWorkerHeartbeat({
              ...parseWorkerSession(request, context.workerId),
              ...(await parseWorkerJson(request, workerHeartbeatSchema)),
            }),
          );
        } catch (error) {
          return workerErrorResponse(error, "Could not record heartbeat");
        }
      },
    },
  },
});
