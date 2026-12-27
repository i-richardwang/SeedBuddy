import {
  createFileRoute,
  getRouteApi,
  notFound,
  redirect,
  stripSearchParams,
} from "@tanstack/react-router";
import { z } from "zod";

import {
  EXPERIMENT_TABS,
  type ExperimentFrame,
  type ExperimentView,
} from "../../domain/experiments/read-model";
import {
  DEFAULT_UNIT_PAGE_SIZE,
  experimentIdSchema,
  MAX_UNIT_QUERY_LENGTH,
  treatmentIdSchema,
} from "../../domain/experiments/schema";
import { ExperimentPageView } from "../../features/experiments/ExperimentPageView";
import {
  unitTablePageSchema,
  unitTableSearch,
  unitTableSizeSchema,
} from "../../features/experiments/unit-table";
import { getExperimentPage } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import {
  PageHeaderSkeleton,
  TableSkeleton,
  TabsSkeleton,
} from "../../ui/kit/PageSkeleton";
import { PageColumnSkeleton } from "../../ui/Page";

const searchDefaults = {
  tab: "units",
  page: 1,
  size: DEFAULT_UNIT_PAGE_SIZE,
} as const;

const experimentSearchSchema = z.object({
  tab: z
    .enum(EXPERIMENT_TABS)
    .default(searchDefaults.tab)
    .catch(searchDefaults.tab),
  treatment: treatmentIdSchema.optional().catch(undefined),
  q: z.string().trim().max(MAX_UNIT_QUERY_LENGTH).optional().catch(undefined),
  page: unitTablePageSchema,
  size: unitTableSizeSchema,
});

type ExperimentSearch = z.infer<typeof experimentSearchSchema>;

function viewOf(search: ExperimentSearch): ExperimentView {
  const query = search.q?.trim() || undefined;
  return search.tab === "units"
    ? {
        tab: "units",
        units: {
          treatment: search.treatment ?? null,
          ...(query ? { query } : {}),
          page: search.page,
          pageSize: search.size,
        },
      }
    : { tab: search.tab };
}

export const Route = createFileRoute("/_workbench/experiments/$experiment/")({
  validateSearch: experimentSearchSchema,
  search: { middlewares: [stripSearchParams(searchDefaults)] },
  loaderDeps: ({ search }) => viewOf(search),
  loader: async ({ params, deps: view }) => {
    if (!experimentIdSchema.safeParse(params.experiment).success) {
      throw notFound();
    }
    const page = await getExperimentPage({
      data: { experiment: params.experiment, view },
    });
    if (!page) throw notFound();
    if ("instead" in page) {
      throw redirect({
        to: "/experiments/$experiment",
        params,
        search: { tab: "units", ...unitTableSearch(page.instead) },
        replace: true,
      });
    }
    return page;
  },
  staticData: {
    crumbs: ({ loaderData }) => {
      const { frame } = loaderData as { frame: ExperimentFrame };
      return [
        { label: m.experiments_label(), href: "/experiments" },
        { label: frame.experiment.name },
      ];
    },
  },
  head: ({ loaderData }) => ({
    meta: [{ title: documentTitle(loaderData?.frame.experiment.name) }],
  }),
  pendingComponent: () => (
    <PageColumnSkeleton wide>
      <PageHeaderSkeleton icon meta />
      <TabsSkeleton tabs={3} />
      <TableSkeleton />
    </PageColumnSkeleton>
  ),
  component: ExperimentPage,
});

const workbench = getRouteApi("/_workbench");

function ExperimentPage() {
  const { frame, models, versions, view } = Route.useLoaderData();
  const { status } = workbench.useLoaderData();
  const navigate = Route.useNavigate();
  return (
    <ExperimentPageView
      frame={frame}
      models={models}
      versions={versions}
      view={view}
      status={status}
      onTabChange={(tab) => void navigate({ search: { tab }, replace: true })}
      onUnitsPage={(next, options) =>
        void navigate({
          search: (previous) => ({ ...previous, ...next }),
          replace: options?.replace,
        })
      }
    />
  );
}
