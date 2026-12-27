import { createFileRoute } from "@tanstack/react-router";

import { apiResponse } from "../server/transport/http/failure";
import { serveMcp } from "../server/transport/mcp/server";

export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: {
      ANY: ({ request }) => apiResponse(() => serveMcp(request)),
    },
  },
});
