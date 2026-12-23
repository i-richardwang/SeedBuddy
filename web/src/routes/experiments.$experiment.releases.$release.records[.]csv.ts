import { createFileRoute } from "@tanstack/react-router";

import { releaseRefSchema } from "../domain/experiments/releases";
import {
  experimentLongTable,
  experimentLongTableFilename,
} from "../features/experiments/long-table";
import { csv } from "../lib/spreadsheet/csv";
import { frozenResult } from "../server/queries/public";
import { attachmentResponse } from "../server/transport/http/attachment";

export const Route = createFileRoute(
  "/experiments/$experiment/releases/$release/records.csv",
)({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const ref = releaseRefSchema.safeParse(params);
        const result = ref.success ? await frozenResult(ref.data) : null;
        if (!result) return new Response("Not found", { status: 404 });
        const { release, records } = result;
        return attachmentResponse(
          csv(experimentLongTable(records, release)),
          "text/csv; charset=utf-8",
          experimentLongTableFilename(records.experiment, release),
        );
      },
    },
  },
});
