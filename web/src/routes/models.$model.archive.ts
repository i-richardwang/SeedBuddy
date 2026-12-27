import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { archiveFilename } from "../domain/corpus/archive-format";
import { CorpusManifestTooLargeError } from "../domain/corpus/errors";
import { NotFoundError } from "../domain/errors";
import { resourceIdSchema } from "../domain/identifiers/schema";
import { corpusArchive } from "../server/corpus/public";
import { attachmentResponse } from "../server/transport/http/attachment";

export const Route = createFileRoute("/models/$model/archive")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const tag = new URL(request.url).searchParams.get("tag") ?? undefined;
        if (
          !resourceIdSchema.safeParse(params.model).success ||
          !z.uuid().optional().safeParse(tag).success
        ) {
          return new Response("Not found", { status: 404 });
        }
        try {
          const found = await corpusArchive(params.model, tag);
          return attachmentResponse(
            found.archive,
            "application/zip",
            archiveFilename(found.modelId, found.tag),
          );
        } catch (error) {
          if (error instanceof NotFoundError)
            return new Response("Not found", { status: 404 });
          if (error instanceof CorpusManifestTooLargeError) {
            return new Response(error.message, { status: 422 });
          }
          throw error;
        }
      },
    },
  },
});
