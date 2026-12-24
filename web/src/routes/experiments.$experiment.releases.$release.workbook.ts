import { createFileRoute } from "@tanstack/react-router";

import { releaseRefSchema } from "../domain/experiments/releases";
import { today } from "../domain/experiments/schema";
import {
  experimentWorkbook,
  experimentWorkbookFilename,
} from "../features/experiments/workbook";
import { readResult } from "../server/queries/public";
import { workbookResponse } from "../server/transport/http/workbook";

export const Route = createFileRoute(
  "/experiments/$experiment/releases/$release/workbook",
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
        return workbookResponse(
          experimentWorkbook(result, today(), release),
          experimentWorkbookFilename(result.design.experiment, release),
        );
      },
    },
  },
});
