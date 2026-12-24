import {
  createFileRoute,
  getRouteApi,
  Link,
  notFound,
  redirect,
  stripSearchParams,
} from "@tanstack/react-router";
import {
  Beaker,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Pin,
  Plus,
} from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import {
  type DesignObservation,
  EXPERIMENT_TABS,
  type ExperimentFrame,
  type ExperimentView,
} from "../../domain/experiments/read-model";
import type { ResultRelease } from "../../domain/experiments/releases";
import {
  DEFAULT_UNIT_PAGE_SIZE,
  type Experiment,
  experimentIdSchema,
  MAX_UNIT_QUERY_LENGTH,
  treatmentIdSchema,
} from "../../domain/experiments/schema";
import { bindingLabel } from "../../features/experiments/copy";
import { ExperimentMenu } from "../../features/experiments/ExperimentMenu";
import { measureFormula } from "../../features/experiments/labels";
import {
  type PhotoPlacing,
  readPhotoPlacing,
} from "../../features/experiments/observation-photos";
import { RecordObservationDialog } from "../../features/experiments/RecordObservationDialog";
import {
  ReleasesDrawer,
  readReleases,
} from "../../features/experiments/ReleasesDrawer";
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
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { Icon } from "../../ui/kit/Icon";
import {
  PageHeaderSkeleton,
  TableSkeleton,
  TabsSkeleton,
} from "../../ui/kit/PageSkeleton";
import { Status } from "../../ui/kit/Status";
import { Tabs } from "../../ui/kit/Tabs";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip, Tooltip } from "../../ui/kit/Tooltip";
import { modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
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
  const navigate = Route.useNavigate();
  const { experiment, treatments, observations } = frame;
  const [notesOpen, setNotesOpen] = useState(false);
  const recording = useLoadedDialog<{ record: PhotoPlacing }>();
  const record = () =>
    recording.show(
      "record",
      () => readPhotoPlacing({ experiment: experiment.id }),
      m.experiment_units_not_loaded(),
    );
  const releases = useLoadedDialog<{ releases: ResultRelease[] }>();
  const showReleases = () =>
    releases.show(
      "releases",
      () => readReleases(experiment.id),
      m.releases_not_loaded(),
    );
  useReadingProgress(frame);
  const active = experiment.archivedAt === null;
  const { status } = workbench.useLoaderData();
  const runnable = versions.some(
    (version) => version.id === frame.effectiveVersionId,
  );
  const blocked =
    status !== null && status.onlineWorkers <= status.busyTrainingWorkers;
  const waiting = active && frame.progress.waiting > 0;
  const totalUnits = treatments.reduce((sum, item) => sum + item.units, 0);
  const versionSummary = bindingLabel(
    experiment.pinnedVersionId,
    frame.effectiveVersionId,
  );
  const isPinned = experiment.pinnedVersionId !== null;

  const topBanner = !active ? (
    <Alert type="info" title={m.exp_readonly()} />
  ) : !runnable && frame.progress.photographs > 0 ? (
    <NoVersionAlert model={experiment.modelId} />
  ) : waiting && runnable && blocked && status !== null ? (
    <Alert
      type="warning"
      title={
        status.onlineWorkers === 0
          ? m.experiment_waiting_offline()
          : m.experiment_waiting_training()
      }
      action={
        <Button size="small" render={<Link to="/workers" />}>
          {m.workers_label()}
        </Button>
      }
    />
  ) : frame.pendingAiImages > 0 &&
    frame.firstPendingUnit &&
    frame.firstPendingObservation ? (
    <Alert
      type="warning"
      title={m.exp_review_pending({ count: frame.pendingAiImages })}
      action={
        <Button
          size="small"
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
  ) : null;

  return (
    <Page
      wide
      title={experiment.name}
      icon={Beaker}
      status={!active ? <Tag>{m.exp_archived()}</Tag> : undefined}
      meta={[
        <span key="model" className="inline-flex items-center gap-2">
          <Tooltip title={versionSummary}>
            <TextLink
              render={
                <Link
                  to="/models/$model"
                  params={{ model: experiment.modelId }}
                />
              }
            >
              {modelName(frame.model)}
            </TextLink>
          </Tooltip>
          {frame.effectiveVersionId === null ? (
            <Tag size="small" color="warning">
              {m.exp_no_version()}
            </Tag>
          ) : isPinned ? (
            <Tooltip title={versionSummary}>
              <Text
                as="span"
                size="xs"
                type="tertiary"
                className="inline-flex items-center gap-1"
              >
                <Icon icon={Pin} size={12} />
                {m.exp_pinned_short()}
              </Text>
            </Tooltip>
          ) : null}
        </span>,
        m.experiment_meta_inoculated({
          day: formatDay(experiment.inoculatedOn),
        }),
        experiment.plantMaterial ? (
          <OverflowTooltip key="material" title={experiment.plantMaterial}>
            <span className="inline-block max-w-52 truncate align-bottom">
              {experiment.plantMaterial}
            </span>
          </OverflowTooltip>
        ) : null,
      ].filter(Boolean)}
      actions={
        <>
          {active ? (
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
            observations={observations}
            experiment={experiment}
            models={models}
            versions={versions}
            defaultVersionId={frame.defaultVersionId}
            hasRecords={frame.hasRecords}
            releases={frame.releases}
            onReleases={showReleases}
          />
        </>
      }
    >
      <ExperimentDetailsDisclosure
        experiment={experiment}
        observations={observations}
        versionSummary={versionSummary}
        open={notesOpen}
        onToggle={() => setNotesOpen((current) => !current)}
      />
      {topBanner}
      <Tabs
        aria-label={experiment.name}
        activeKey={view.tab}
        extra={
          waiting && runnable && !blocked ? (
            <Status tone="info">
              {m.experiment_waiting_queued({ count: frame.progress.waiting })}
            </Status>
          ) : null
        }
        items={[
          {
            key: "units",
            label: (
              <>
                {m.units_label()}
                <Tag size="small">{formatCount(totalUnits)}</Tag>
              </>
            ),
          },
          { key: "summary", label: m.experiment_summary() },
          {
            key: "treatments",
            label: (
              <>
                {m.treatments_label()}
                <Tag size="small">{formatCount(treatments.length)}</Tag>
              </>
            ),
          },
        ]}
        // Reset units-tab params (treatment, page, size) when switching tabs.
        onChange={(tab) => void navigate({ search: { tab }, replace: true })}
      />
      {view.tab === "units" ? (
        <UnitsTable
          key={experiment.id}
          frame={frame}
          units={view.units}
          onPage={(next, options) =>
            void navigate({
              search: (previous) => ({ ...previous, ...next }),
              replace: options?.replace,
            })
          }
        />
      ) : view.tab === "summary" ? (
        <TreatmentSummary
          key={experiment.id}
          experiment={experiment}
          treatments={treatments}
          observations={observations}
          summary={view.summary}
          fingerprint={view.fingerprint}
          extra={
            <Button
              size="small"
              icon={Bookmark}
              loading={releases.loading}
              onClick={showReleases}
            >
              {m.releases_label()}
              {frame.releases > 0 ? (
                <Tag size="small">{formatCount(frame.releases)}</Tag>
              ) : null}
            </Button>
          }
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
                    <Button loading={recording.loading} onClick={record}>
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
          experiment={experiment}
          observations={observations}
          placing={recording.last.value}
          open={recording.open}
          onClose={recording.close}
        />
      ) : null}
      {releases.last ? (
        <ReleasesDrawer
          experiment={experiment}
          hasRecords={frame.hasRecords}
          initial={releases.last.value}
          open={releases.open}
          onClose={releases.close}
        />
      ) : null}
    </Page>
  );
}

function ExperimentDetailsDisclosure({
  experiment,
  observations,
  versionSummary,
  open,
  onToggle,
}: {
  experiment: Experiment;
  observations: readonly DesignObservation[];
  versionSummary: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { notes, explantType, baseMedium, countsUnclear } = experiment;
  const trimmedNotes = notes.trim();
  const formula = measureFormula("rate", experiment, observations);
  const preview = [
    formula,
    ...(trimmedNotes
      ? [trimmedNotes.split(/\r?\n/)[0]]
      : [explantType, baseMedium]),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Block variant="filled" className="px-3 py-2" gap={8}>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-3 border-0 bg-transparent p-0 text-start"
        onClick={onToggle}
      >
        <Text
          as="span"
          size="xs"
          type="secondary"
          className={open ? "whitespace-nowrap" : "min-w-0 flex-1 truncate"}
          weight={open ? "medium" : undefined}
        >
          {open ? m.details_label() : preview}
        </Text>
        <Text
          as="span"
          size="xs"
          type="tertiary"
          className="inline-flex shrink-0 items-center gap-1"
        >
          <span>{open ? m.exp_notes_collapse() : m.exp_notes_expand()}</span>
          <Icon icon={open ? ChevronUp : ChevronDown} size={14} />
        </Text>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t pt-3">
          {trimmedNotes ? (
            <Text
              as="p"
              size="base"
              type="secondary"
              className="max-w-3xl whitespace-pre-wrap"
            >
              {notes}
            </Text>
          ) : null}
          <Descriptions>
            <DescriptionsItem label={m.measurement_label()}>
              {formula}
            </DescriptionsItem>
            <DescriptionsItem label={m.exp_version_column()}>
              {versionSummary}
            </DescriptionsItem>
            {explantType ? (
              <DescriptionsItem label={m.explant_type_label()}>
                {explantType}
              </DescriptionsItem>
            ) : null}
            {baseMedium ? (
              <DescriptionsItem label={m.base_medium_label()}>
                {baseMedium}
              </DescriptionsItem>
            ) : null}
            {countsUnclear ? (
              <DescriptionsItem label={m.experiment_field_counts_unclear()}>
                {m.workbook_included()}
              </DescriptionsItem>
            ) : null}
          </Descriptions>
        </div>
      ) : null}
    </Block>
  );
}
