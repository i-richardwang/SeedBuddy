import { createFileRoute, notFound } from "@tanstack/react-router";
import { z } from "zod";

import { sampleFiltersSchema } from "../../domain/corpus/filters";
import { MODEL_TABS, type ModelDetail } from "../../domain/models/read-model";
import { modelCrumbs } from "../../features/models/crumbs";
import { ModelDetailView } from "../../features/models/ModelDetailView";
import { getModelDetail, getVersionComparison } from "../../functions/models";
import { documentTitle } from "../../ui/documentTitle";
import {
  PageHeaderSkeleton,
  TableSkeleton,
  TabsSkeleton,
} from "../../ui/kit/PageSkeleton";
import { modelName } from "../../ui/model-names";
import { PageColumnSkeleton, PageSectionSkeleton } from "../../ui/Page";

const modelSearchSchema = z.object({
  ...sampleFiltersSchema.shape,
  tab: z.enum(MODEL_TABS).optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
  sources: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/_workbench/models/$model")({
  validateSearch: modelSearchSchema,
  loaderDeps: ({ search }) => ({
    task: search.tab === "review" ? search.task : undefined,
    version: search.version,
    tab: search.tab ?? "versions",
  }),
  loader: async ({ params, deps }) => {
    const overview = await getModelDetail({
      data: { model: params.model, tab: deps.tab, task: deps.task },
    });
    if (!overview) throw notFound();
    const candidate =
      overview.tab === "versions" &&
      overview.versions.find(
        ({ version, current }) =>
          version.id === deps.version && version.artifact && !current,
      );
    const comparison = candidate
      ? await getVersionComparison({
          data: { model: params.model, version: candidate.version.id },
        })
      : null;
    return { ...overview, comparison };
  },
  staticData: {
    crumbs: ({ loaderData }) => modelCrumbs((loaderData as ModelDetail).model),
  },
  head: ({ loaderData }) => ({
    meta: [{ title: documentTitle(loaderData && modelName(loaderData.model)) }],
  }),
  pendingComponent: () => (
    <PageColumnSkeleton>
      <PageHeaderSkeleton icon meta />
      <TabsSkeleton tabs={4} />
      <PageSectionSkeleton>
        <TableSkeleton rows={3} />
      </PageSectionSkeleton>
      <PageSectionSkeleton>
        <TableSkeleton rows={3} />
      </PageSectionSkeleton>
    </PageColumnSkeleton>
  ),
  component: ModelPage,
});

function ModelPage() {
  const { comparison, ...detail } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ModelDetailView
      detail={detail}
      comparison={comparison}
      search={search}
      onNavigateSearch={(next, options) =>
        void navigate({ search: next, ...options })
      }
    />
  );
}
