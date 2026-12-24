import { createFileRoute } from "@tanstack/react-router";

import { experimentIdSchema, today } from "../domain/experiments/schema";
import {
  experimentWorkbook,
  experimentWorkbookFilename,
} from "../features/experiments/workbook";
import { readResult } from "../server/queries/public";
import { workbookResponse } from "../server/transport/http/workbook";

export const Route = createFileRoute("/experiments/$experiment/workbook")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!experimentIdSchema.safeParse(params.experiment).success)
          return new Response("Not found", { status: 404 });
        const read = await readResult(params.experiment, "live");
        if (!read) return new Response("Not found", { status: 404 });
        const { result, release } = read;
        return workbookResponse(
          experimentWorkbook(result, today(), release),
          experimentWorkbookFilename(result.design.experiment, release),
        );
      },
    },
  },
});
