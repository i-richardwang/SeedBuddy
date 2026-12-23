import { createFileRoute } from "@tanstack/react-router";

import { releaseRefSchema } from "../domain/experiments/releases";
import { today } from "../domain/experiments/schema";
import {
  experimentWorkbook,
  experimentWorkbookFilename,
} from "../features/experiments/workbook";
import { frozenResult } from "../server/queries/public";
import { workbookResponse } from "../server/transport/http/workbook";

export const Route = createFileRoute(
  "/experiments/$experiment/releases/$release/workbook",
)({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const ref = releaseRefSchema.safeParse(params);
        const result = ref.success ? await frozenResult(ref.data) : null;
        if (!result) return new Response("Not found", { status: 404 });
        const { release, records } = result;
        return workbookResponse(
          experimentWorkbook(records, today(), release),
          experimentWorkbookFilename(records.experiment, release),
        );
      },
    },
  },
});
