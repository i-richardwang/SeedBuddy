import {
  createFileRoute,
  notFound,
  retainSearchParams,
} from "@tanstack/react-router";
import { z } from "zod";

import {
  identifierLabel,
  resourceIdSchema,
} from "../../domain/identifiers/schema";
import type { TrainingRecordDetail } from "../../domain/training/read-model";
import { modelCrumbs } from "../../features/models/crumbs";
import { EpochChartsSkeleton } from "../../features/training/EpochCharts";
import { ParametersListSkeleton } from "../../features/training/ParametersList";
import { TrainingRunView } from "../../features/training/TrainingRunView";
import { getTrainingRecord } from "../../functions/training";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { Card } from "../../ui/kit/Card";
import { PageHeaderSkeleton } from "../../ui/kit/PageSkeleton";
import { StatisticHeroSkeleton } from "../../ui/kit/Statistic";
import { modelName } from "../../ui/model-names";
import { PageColumnSkeleton, PageSectionSkeleton } from "../../ui/Page";

export const Route = createFileRoute("/_workbench/models/$model_/runs/$runId")({
  validateSearch: z.object({
    version: resourceIdSchema.optional().catch(undefined),
    tag: z.uuid().optional().catch(undefined),
  }),
  search: { middlewares: [retainSearchParams(["tag"])] },
  loader: async ({ params }) => {
    const detail = await getTrainingRecord({ data: params });
    if (!detail) throw notFound();
    return detail;
  },
  staticData: {
    crumbs: ({ params, loaderData }) => [
      ...modelCrumbs((loaderData as TrainingRecordDetail).model),
      { label: identifierLabel(params.runId) },
    ],
  },
  head: ({ params, loaderData }) => ({
    meta: [
      {
        title: documentTitle(
          m.training_run_page_title({
            run: identifierLabel(params.runId),
            model: loaderData ? modelName(loaderData.model) : "",
          }),
        ),
      },
    ],
  }),
  pendingComponent: () => (
    <PageColumnSkeleton>
      <PageHeaderSkeleton icon meta />
      <StatisticHeroSkeleton />
      <PageSectionSkeleton>
        <Card>
          <EpochChartsSkeleton />
        </Card>
      </PageSectionSkeleton>
      <PageSectionSkeleton>
        <Card>
          <ParametersListSkeleton />
        </Card>
      </PageSectionSkeleton>
    </PageColumnSkeleton>
  ),
  component: RunPage,
});

function RunPage() {
  const detail = Route.useLoaderData();
  const { version, tag } = Route.useSearch();
  return <TrainingRunView detail={detail} version={version} tag={tag} />;
}
