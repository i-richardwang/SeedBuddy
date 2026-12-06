import { createFileRoute } from "@tanstack/react-router";

import { apiResponse } from "../server/transport/http/failure";
import {
  handlePersonalWorkerEnrollment,
  handlePersonalWorkerStatus,
} from "../server/transport/http/personal-worker";

export const Route = createFileRoute("/api/personal-workers")({
  server: {
    handlers: {
      GET: ({ request }) =>
        apiResponse(() => handlePersonalWorkerStatus(request)),
      POST: ({ request }) =>
        apiResponse(() => handlePersonalWorkerEnrollment(request)),
    },
  },
});
