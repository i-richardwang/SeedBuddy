import { Link } from "@tanstack/react-router";
import {
  Beaker,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Pin,
  Plus,
} from "lucide-react";
import { useState } from "react";

import type {
  DesignObservation,
  ExperimentFrame,
} from "../../domain/experiments/read-model";
import type { ResultRelease } from "../../domain/experiments/releases";
import type { Experiment } from "../../domain/experiments/schema";
import type { getExperimentPage } from "../../functions/experiments";
import type { getWorkbenchStatus } from "../../functions/workers";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { Icon } from "../../ui/kit/Icon";
import { Status } from "../../ui/kit/Status";
import { Tabs } from "../../ui/kit/Tabs";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip, Tooltip } from "../../ui/kit/Tooltip";
import { modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { Page } from "../../ui/Page";
import { NoVersionAlert } from "../models/NoVersionAlert";
import { bindingLabel } from "./copy";
import { ExperimentMenu } from "./ExperimentMenu";
import { measureFormula } from "./labels";
import type { ModelOption } from "./ModelField";
import { type PhotoPlacing, readPhotoPlacing } from "./observation-photos";
import { RecordObservationDialog } from "./RecordObservationDialog";
import { ReleasesDrawer, readReleases } from "./ReleasesDrawer";
import { useReadingProgress } from "./reading-progress";
import { TreatmentSummary } from "./TreatmentSummary";
import { TreatmentsTable } from "./TreatmentsTable";
import { UnitsTable } from "./UnitsTable";

type ExperimentPageData = Exclude<
  NonNullable<Awaited<ReturnType<typeof getExperimentPage>>>,
  { instead: unknown }
>;
type ExperimentViewData = ExperimentPageData["view"];
type WorkerStatus = Awaited<ReturnType<typeof getWorkbenchStatus>>;

export function ExperimentPageView({
  frame,
  models,
  versions,
  view,
  status,
  onTabChange,
  onUnitsPage,
}: {
  frame: ExperimentFrame;
  models: ModelOption[];
  versions: { id: string }[];
  view: ExperimentViewData;
  status: WorkerStatus | null;
  onTabChange: (tab: ExperimentViewData["tab"]) => void;
  onUnitsPage: (
    next: {
      treatment?: string;
      q?: string;
      page?: number;
      size?: number;
    },
    options?: { replace?: boolean },
  ) => void;
}) {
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
        onChange={onTabChange}
      />
      {view.tab === "units" ? (
        <UnitsTable
          key={experiment.id}
          frame={frame}
          units={view.units}
          onPage={onUnitsPage}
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
