import { createFileRoute } from "@tanstack/react-router";

import { experimentIdSchema } from "../domain/experiments/schema";
import {
  experimentLongTable,
  experimentLongTableFilename,
} from "../features/experiments/long-table";
import { csv } from "../lib/spreadsheet/csv";
import { experimentRecordsDetail } from "../server/queries/public";
import { attachmentResponse } from "../server/transport/http/attachment";

export const Route = createFileRoute("/experiments/$experiment/records.csv")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!experimentIdSchema.safeParse(params.experiment).success)
          return new Response("Not found", { status: 404 });
        const records = await experimentRecordsDetail(params.experiment);
        if (!records) return new Response("Not found", { status: 404 });
        return attachmentResponse(
          csv(experimentLongTable(records)),
          "text/csv; charset=utf-8",
          experimentLongTableFilename(records.experiment),
        );
      },
    },
  },
});
