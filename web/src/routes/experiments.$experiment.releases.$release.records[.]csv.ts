import { createFileRoute } from "@tanstack/react-router";

import { releaseRefSchema } from "../domain/experiments/releases";
import {
  experimentLongTable,
  experimentLongTableFilename,
} from "../features/experiments/long-table";
import { csv } from "../lib/spreadsheet/csv";
import { readResult } from "../server/queries/public";
import { attachmentResponse } from "../server/transport/http/attachment";

export const Route = createFileRoute(
  "/experiments/$experiment/releases/$release/records.csv",
)({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const ref = releaseRefSchema.safeParse(params);
        const read =
          ref.success &&
          (await readResult(ref.data.experiment, {
            releaseId: ref.data.release,
          }));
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
