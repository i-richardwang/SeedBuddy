import { createFileRoute } from "@tanstack/react-router";

import { serveImageUpload } from "../server/transport/http/image-upload";

export const Route = createFileRoute("/api/images")({
  server: {
    handlers: {
      POST: ({ request }) => serveImageUpload(request),
    },
  },
});
