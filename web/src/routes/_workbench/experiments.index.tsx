import { createFileRoute, stripSearchParams } from "@tanstack/react-router";
import { Beaker, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";

import {
  type ExperimentSort,
  ExperimentsTable,
} from "../../features/experiments/ExperimentsTable";
import { NewExperimentDialog } from "../../features/experiments/NewExperimentDialog";
import { getExperiments } from "../../functions/experiments";
import { getModelOptions } from "../../functions/models";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { PageHeaderSkeleton, TableSkeleton } from "../../ui/kit/PageSkeleton";
import { Tabs } from "../../ui/kit/Tabs";
import { Tag } from "../../ui/kit/Tag";
import { formatCount } from "../../ui/numbers";
import { Page, PageColumnSkeleton } from "../../ui/Page";

const searchDefaults = {
  tab: "active",
  q: "",
  sort: "created",
  page: 1,
} as const;

const experimentsSearchSchema = z.object({
  tab: z
    .enum(["active", "archived"])
    .default(searchDefaults.tab)
    .catch(searchDefaults.tab),
  q: z.string().default(searchDefaults.q).catch(searchDefaults.q),
  model: z.string().optional().catch(undefined),
  sort: z
    .enum(["created", "observed"])
    .default(searchDefaults.sort)
    .catch(searchDefaults.sort),
  page: z
    .number()
    .int()
    .min(1)
    .default(searchDefaults.page)
    .catch(searchDefaults.page),
});

export const Route = createFileRoute("/_workbench/experiments/")({
  validateSearch: experimentsSearchSchema,
  search: { middlewares: [stripSearchParams(searchDefaults)] },
  loader: () => Promise.all([getExperiments(), getModelOptions()]),
  staticData: { crumbs: () => [{ label: m.experiments_label() }] },
  head: () => ({
    meta: [{ title: documentTitle(m.experiments_label()) }],
  }),
  pendingComponent: () => (
    <PageColumnSkeleton>
      <PageHeaderSkeleton />
      <TableSkeleton />
    </PageColumnSkeleton>
  ),
  component: ExperimentsPage,
});

function ExperimentsPage() {
  const [experiments, models] = Route.useLoaderData();
  const { tab, q, model, sort, page } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [creating, setCreating] = useState(false);
  const activeExperiments = experiments.filter((e) => !e.experiment.archivedAt);
  const archivedExperiments = experiments.filter(
    (e) => !!e.experiment.archivedAt,
  );
  const shownTab = archivedExperiments.length > 0 ? tab : "active";

  useEffect(() => {
    if (tab === "archived" && archivedExperiments.length === 0) {
      void navigate({
        search: (previous) => ({ ...previous, tab: "active", page: 1 }),
        replace: true,
      });
    }
  }, [tab, archivedExperiments.length, navigate]);

  const updateSearch = (
    patch: Partial<{
      tab: "active" | "archived";
      q: string;
      model: string | undefined;
      sort: ExperimentSort;
      page: number;
    }>,
    replace = true,
  ) => {
    void navigate({
      search: (previous) => ({ ...previous, ...patch }),
      replace,
    });
  };

  const create = (
    <Button type="primary" icon={Plus} onClick={() => setCreating(true)}>
      {m.experiment_new()}
    </Button>
  );

  return (
    <Page
      title={m.experiments_label()}
      actions={experiments.length > 0 ? create : undefined}
    >
      {archivedExperiments.length > 0 ? (
        <Tabs
          aria-label={m.experiments_label()}
          activeKey={shownTab}
          onChange={(nextTab) =>
            updateSearch({ tab: nextTab, model: undefined, page: 1 }, false)
          }
          items={[
            {
              key: "active",
              label: (
                <>
                  {m.exp_active()}
                  <Tag size="small">
                    {formatCount(activeExperiments.length)}
                  </Tag>
                </>
              ),
            },
            {
              key: "archived",
              label: (
                <>
                  {m.exp_archived()}
                  <Tag size="small">
                    {formatCount(archivedExperiments.length)}
                  </Tag>
                </>
              ),
            },
          ]}
        />
      ) : null}
      <ExperimentsTable
        key={shownTab}
        experiments={
          shownTab === "archived" ? archivedExperiments : activeExperiments
        }
        search={{
          query: q,
          model: model ?? null,
          sort,
          page,
        }}
        onSearchChange={(patch, options) =>
          updateSearch(
            {
              ...(patch.query !== undefined ? { q: patch.query } : {}),
              ...(patch.model !== undefined
                ? { model: patch.model ?? undefined }
                : {}),
              ...(patch.sort !== undefined ? { sort: patch.sort } : {}),
              ...(patch.page !== undefined ? { page: patch.page } : {}),
            },
            !options?.push,
          )
        }
        empty={
          <Empty
            icon={Beaker}
            title={
              shownTab === "active"
                ? m.experiments_empty()
                : m.exp_archived_empty()
            }
            description={
              shownTab === "active"
                ? m.experiments_empty_description()
                : undefined
            }
            action={experiments.length === 0 ? create : undefined}
          />
        }
      />
      <NewExperimentDialog
        models={models}
        open={creating}
        onClose={() => setCreating(false)}
      />
    </Page>
  );
}
