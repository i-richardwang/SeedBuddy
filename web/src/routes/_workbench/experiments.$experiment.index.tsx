import {
  createFileRoute,
  getRouteApi,
  Link,
  notFound,
  redirect,
  stripSearchParams,
} from "@tanstack/react-router";
import { Beaker, Plus } from "lucide-react";
import { z } from "zod";

import {
  EXPERIMENT_TABS,
  type ExperimentFrame,
  type ExperimentView,
} from "../../domain/experiments/read-model";
import {
  DEFAULT_UNIT_PAGE_SIZE,
  experimentIdSchema,
  treatmentIdSchema,
} from "../../domain/experiments/schema";
import { bindingLabel, joinFacts } from "../../features/experiments/copy";
import { ExperimentMenu } from "../../features/experiments/ExperimentMenu";
import {
  type PhotoPlacing,
  readPhotoPlacing,
} from "../../features/experiments/observation-photos";
import { RecordObservationDialog } from "../../features/experiments/RecordObservationDialog";
import { useReadingProgress } from "../../features/experiments/reading-progress";
import { TreatmentSummary } from "../../features/experiments/TreatmentSummary";
import { TreatmentsTable } from "../../features/experiments/TreatmentsTable";
import { UnitsTable } from "../../features/experiments/UnitsTable";
import {
  unitTablePageSchema,
  unitTableSearch,
  unitTableSizeSchema,
} from "../../features/experiments/unit-table";
import { NoVersionAlert } from "../../features/models/NoVersionAlert";
import { getExperimentPage } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import { documentTitle } from "../../ui/documentTitle";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import {
  PageHeaderSkeleton,
  TableSkeleton,
  TabsSkeleton,
} from "../../ui/kit/PageSkeleton";
import { Tabs } from "../../ui/kit/Tabs";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { modelName } from "../../ui/model-names";
import { Page, PageColumnSkeleton } from "../../ui/Page";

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
  page: unitTablePageSchema,
  size: unitTableSizeSchema,
});

type ExperimentSearch = z.infer<typeof experimentSearchSchema>;

function viewOf(search: ExperimentSearch): ExperimentView {
  return search.tab === "units"
    ? {
        tab: "units",
        units: {
          treatment: search.treatment ?? null,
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
    <PageColumnSkeleton>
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
  const navigate = Route.useNavigate();
  const { experiment, treatments, observations } = frame;
  const recording = useLoadedDialog<{ record: PhotoPlacing }>();
  const record = () =>
    recording.show(
      "record",
      () => readPhotoPlacing({ experiment: experiment.id }),
      m.experiment_units_not_loaded(),
    );
  useReadingProgress(frame);
  const active = experiment.archivedAt === null;
  const { status } = workbench.useLoaderData();
  const runnable = versions.some(
    (version) => version.id === frame.effectiveVersionId,
  );
  const blocked = status.onlineWorkers <= status.busyTrainingWorkers;
  const waiting = active && frame.progress.waiting > 0;
  const summaryEmpty =
    view.tab === "summary" &&
    !view.summary.cells.some((cell) => cell.count !== null);
  return (
    <Page
      title={experiment.name}
      icon={Beaker}
      meta={[
        <TextLink
          key="model"
          render={
            <Link to="/models/$model" params={{ model: experiment.modelId }} />
          }
        >
          {joinFacts([
            modelName(frame.model),
            bindingLabel(experiment.pinnedVersionId, frame.effectiveVersionId),
          ])}
        </TextLink>,
        experiment.archivedAt && <Tag key="archived">{m.exp_archived()}</Tag>,
        experiment.plantMaterial,
        experiment.explantType,
        experiment.baseMedium,
        m.experiment_meta_inoculated({
          day: formatDay(experiment.inoculatedOn),
        }),
      ].filter(Boolean)}
      actions={
        <>
          {active && !summaryEmpty ? (
            <Button
              type="primary"
              icon={Plus}
              loading={recording.loading}
              onClick={record}
            >
              {m.observation_record()}
            </Button>
          ) : null}
          <ExperimentMenu
            modelFixed={frame.observations.length > 0}
            experiment={experiment}
            models={models}
            versions={versions}
            defaultVersionId={frame.defaultVersionId}
            hasRecords={frame.hasRecords}
          />
        </>
      }
    >
      {experiment.notes && <Text>{experiment.notes}</Text>}
      {!active && <Alert type="info" title={m.exp_readonly()} />}
      {active &&
        frame.pendingAiImages > 0 &&
        frame.firstPendingUnit &&
        frame.firstPendingObservation && (
          <Alert
            type="warning"
            title={m.exp_review_pending({ count: frame.pendingAiImages })}
            action={
              <Button
                size="small"
                type="primary"
                render={
                  <Link
                    to="/experiments/$experiment/$unit"
                    params={{
                      experiment: experiment.id,
                      unit: frame.firstPendingUnit,
                    }}
                    search={{
                      observation: frame.firstPendingObservation,
                      queue: "pending",
                      treatment: undefined,
                    }}
                  />
                }
              >
                {m.history_review_action()}
              </Button>
            }
          />
        )}
      {active && !runnable && frame.progress.photographs > 0 && (
        <NoVersionAlert model={experiment.modelId} />
      )}
      {waiting && runnable && (
        <Alert
          type={blocked ? "warning" : "info"}
          title={
            status.onlineWorkers === 0
              ? m.experiment_waiting_offline()
              : blocked
                ? m.experiment_waiting_training()
                : m.experiment_waiting_queued({ count: frame.progress.waiting })
          }
          action={
            blocked && (
              <Button size="small" render={<Link to="/workers" />}>
                {m.workers_label()}
              </Button>
            )
          }
        />
      )}
      <Tabs
        activeKey={view.tab}
        items={[
          { key: "units", label: m.units_label() },
          { key: "summary", label: m.experiment_summary() },
          { key: "treatments", label: m.treatments_label() },
        ]}
        // Reset units-tab params (treatment, page, size) when switching tabs.
        onChange={(tab) => void navigate({ search: { tab }, replace: true })}
      />
      {view.tab === "units" ? (
        <UnitsTable
          // Reset row selection when the filter or page changes.
          key={`${view.units.treatment ?? ""}:${view.units.page}:${view.units.pageSize}`}
          frame={frame}
          units={view.units}
          onPage={(next) =>
            void navigate({
              search: (previous) => ({ ...previous, ...next }),
            })
          }
        />
      ) : view.tab === "summary" ? (
        <TreatmentSummary
          key={experiment.id}
          experiment={experiment.id}
          modelId={frame.model.id}
          treatments={treatments}
          observations={observations}
          summary={view.summary}
          empty={
            <EmptyPlace variant="outlined">
              <Empty
                title={
                  waiting ? m.experiment_cell_waiting() : m.summary_empty()
                }
                description={
                  waiting
                    ? m.summary_waiting({ count: frame.progress.waiting })
                    : active
                      ? m.summary_empty_description()
                      : undefined
                }
                action={
                  active &&
                  !waiting && (
                    <Button
                      type="primary"
                      loading={recording.loading}
                      onClick={record}
                    >
                      {m.observation_record()}
                    </Button>
                  )
                }
              />
            </EmptyPlace>
          }
        />
      ) : (
        <TreatmentsTable
          readOnly={!active}
          experiment={experiment.id}
          treatments={treatments}
        />
      )}

      {active && recording.last ? (
        <RecordObservationDialog
          experiment={experiment.id}
          inoculatedOn={experiment.inoculatedOn}
          model={frame.model}
          observations={observations}
          placing={recording.last.value}
          open={recording.open}
          onClose={recording.close}
        />
      ) : null}
    </Page>
  );
}
