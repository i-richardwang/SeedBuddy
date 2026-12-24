import { createFileRoute } from "@tanstack/react-router";

import { experimentIdSchema } from "../domain/experiments/schema";
import {
  experimentLongTable,
  experimentLongTableFilename,
} from "../features/experiments/long-table";
import { csv } from "../lib/spreadsheet/csv";
import { readResult } from "../server/queries/public";
import { attachmentResponse } from "../server/transport/http/attachment";

export const Route = createFileRoute("/experiments/$experiment/records.csv")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!experimentIdSchema.safeParse(params.experiment).success)
          return new Response("Not found", { status: 404 });
        const read = await readResult(params.experiment, "live");
        if (!read) return new Response("Not found", { status: 404 });
        const { result, release } = read;
        return attachmentResponse(
          csv(experimentLongTable(result, release)),
          "text/csv; charset=utf-8",
          experimentLongTableFilename(result.design.experiment, release),
        );
      },
    },
  },
});
