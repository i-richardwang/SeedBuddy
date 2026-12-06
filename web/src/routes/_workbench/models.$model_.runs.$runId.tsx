import {
  createFileRoute,
  Link,
  notFound,
  retainSearchParams,
} from "@tanstack/react-router";
import {
  ChartLine,
  CircleSlash,
  Pause,
  Play,
  RotateCcw,
  Server,
} from "lucide-react";
import type { ReactNode } from "react";
import { z } from "zod";

import {
  identifierLabel,
  resourceIdSchema,
} from "../../domain/identifiers/schema";
import { bestEpoch } from "../../domain/training/metrics";
import type {
  ManagedTrainingDetail,
  TrainingRecordDetail,
} from "../../domain/training/read-model";
import { TRAINING_PRESETS } from "../../domain/training/recipes";
import {
  isTrainingRunActive,
  isTrainingRunResumable,
} from "../../domain/training/schema";
import { modelCrumbs } from "../../features/models/crumbs";
import {
  EpochCharts,
  EpochChartsSkeleton,
} from "../../features/training/EpochCharts";
import { trainingPresetLabel } from "../../features/training/labels";
import {
  ParametersList,
  ParametersListSkeleton,
} from "../../features/training/ParametersList";
import { runPlacement } from "../../features/training/placement";
import { ResumeTrainingDialog } from "../../features/training/ResumeTrainingDialog";
import { useTrainingRunControl } from "../../features/training/run-control";
import {
  TrainingAttempts,
  TrainingRunAlerts,
} from "../../features/training/TrainingAttempts";
import { TrainingRunState } from "../../features/training/TrainingRunState";
import { getTrainingRecord } from "../../functions/training";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { documentTitle } from "../../ui/documentTitle";
import { IdentifierName } from "../../ui/IdentifierName";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Card } from "../../ui/kit/Card";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { PageHeaderSkeleton } from "../../ui/kit/PageSkeleton";
import { ProgressMeter } from "../../ui/kit/Progress";
import { StatisticHero, StatisticHeroSkeleton } from "../../ui/kit/Statistic";
import { Tag } from "../../ui/kit/Tag";
import { TextLink } from "../../ui/kit/TextLink";
import { Metric } from "../../ui/Metric";
import { modelName } from "../../ui/model-names";
import {
  Page,
  PageColumnSkeleton,
  PageSection,
  PageSectionSkeleton,
} from "../../ui/Page";
import { Timestamp } from "../../ui/Timestamp";

function runHeadline(detail: TrainingRecordDetail): string {
  const date = detail.run.createdAt.slice(0, 10);
  if (detail.kind === "offline") return `${m.training_offline()} · ${date}`;
  const matched = TRAINING_PRESETS.find(
    (preset) =>
      preset.recipe.baseModel.reference ===
        detail.run.recipe.baseModel.reference &&
      preset.recipe.parameters.tile === detail.run.recipe.parameters.tile,
  );
  const base = matched
    ? trainingPresetLabel(matched.id)
    : m.version_source_training();
  return `${base} · ${date}`;
}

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
  return detail.kind === "managed" ? (
    <ManagedRun detail={detail} />
  ) : (
    <History
      detail={detail}
      status={<Tag size="small">{m.training_offline()}</Tag>}
    />
  );
}

function ManagedRun({ detail }: { detail: ManagedTrainingDetail }) {
  const control = useTrainingRunControl(detail);
  const { run, blockedByRunId } = detail;
  const active = isTrainingRunActive(run);
  const resumable = isTrainingRunResumable(run);
  const checkpoint =
    run.checkpoint && (active || resumable) ? run.checkpoint : null;

  const canCancel = control.canStop && (active || resumable);
  const runActions = (
    <>
      {run.state.status === "failed" ? (
        <Button
          type="primary"
          icon={RotateCcw}
          disabled={blockedByRunId !== null}
          onClick={control.resume}
        >
          {m.retry_action()}
        </Button>
      ) : null}
      {run.state.status === "paused" ? (
        <Button
          type="primary"
          icon={Play}
          disabled={blockedByRunId !== null}
          onClick={control.resume}
        >
          {m.training_resume()}
        </Button>
      ) : null}
      {active && control.canStop ? (
        <Button icon={Pause} loading={control.busy} onClick={control.pause}>
          {m.training_pause()}
        </Button>
      ) : null}
      {canCancel ? (
        <PageMenu
          label={m.item_actions({ name: identifierLabel(run.id) })}
          items={[
            {
              key: "cancel",
              icon: CircleSlash,
              danger: true,
              label: m.training_menu_cancel(),
              onClick: control.cancel,
            },
          ]}
        />
      ) : null}
    </>
  );

  return (
    <History
      detail={detail}
      alerts={<TrainingRunAlerts detail={detail} control={control} />}
      facts={
        checkpoint ? [m.training_hero_saved({ epoch: checkpoint.epoch })] : []
      }
      placement={runPlacement(run)}
      status={<TrainingRunState run={detail.run} />}
      runActions={runActions}
    >
      <PageSection title={m.training_attempts()}>
        <TrainingAttempts
          detail={detail}
          control={control}
          empty={<Empty icon={Server} title={m.attempt_empty_title()} />}
        />
      </PageSection>
      {resumable && (
        <ResumeTrainingDialog
          detail={detail}
          open={control.resuming}
          onClose={control.closeResume}
        />
      )}
    </History>
  );
}

function History({
  detail,
  alerts,
  status,
  runActions,
  facts = [],
  placement,
  children,
}: {
  detail: TrainingRecordDetail;
  alerts?: ReactNode;
  status: ReactNode;
  runActions?: ReactNode;
  facts?: ReactNode[];
  placement?: string | null;
  children?: ReactNode;
}) {
  const { run, epochs, model, outputs } = detail;
  const { version, tag } = Route.useSearch();
  const output = outputs.find((item) => item.id === version) ?? outputs[0];
  const selected = output?.selectedEpoch;
  const best = bestEpoch(epochs);
  const total = run.recipe.parameters.epochs;
  const live = detail.kind === "managed" && isTrainingRunActive(detail.run);
  const succeeded =
    detail.kind === "offline" || detail.run.state.status === "succeeded";
  const scopeLabel =
    detail.kind === "offline"
      ? detail.run.externalCorpus.description
      : detail.scopeLabel || m.corpus_all();
  const scope =
    detail.kind === "managed" ? (
      <TextLink
        render={
          <Link
            to="/models/$model"
            params={{ model: detail.model.id }}
            search={{ tab: "samples", tag }}
          />
        }
      >
        {scopeLabel}
      </TextLink>
    ) : (
      scopeLabel
    );
  const area = detail.snapshotArea ?? output?.area;
  const configMeta: { label: string; value: ReactNode }[] = [
    ...(detail.kind === "managed"
      ? [
          {
            label: m.training_sender(),
            value: detail.senderName ?? m.deleted_user(),
          },
        ]
      : []),
    {
      label: m.training_base_model(),
      value: run.recipe.baseModel.reference,
    },
    {
      label: m.training_runtime_label(),
      value: m.training_runtime({
        framework: run.recipe.runtime.framework,
        version: run.recipe.runtime.version,
      }),
    },
    ...(area
      ? [
          {
            label: m.model_area_dish_label(),
            value:
              area === "dish" ? m.version_area_dish() : m.version_area_image(),
          },
        ]
      : []),
  ];

  const compareAction = output && output.id !== detail.currentVersionId && (
    <Button
      type={succeeded ? "primary" : "default"}
      render={
        <Link
          to="/models/$model"
          params={{ model: model.id }}
          search={{ version: output.id }}
        />
      }
    >
      {m.versions_compare()}
    </Button>
  );

  return (
    <Page
      title={runHeadline(detail)}
      icon={ChartLine}
      status={status}
      actions={
        compareAction || runActions ? (
          <Flexbox horizontal align="center" gap={8} wrap="wrap">
            {compareAction}
            {runActions}
          </Flexbox>
        ) : undefined
      }
      meta={[
        <IdentifierName key="id" id={run.id} />,
        scope,
        <Timestamp key="created" value={run.createdAt} />,
        ...(placement ? [placement] : []),
      ]}
    >
      {alerts}
      {epochs.length > 0 || live ? (
        <StatisticHero
          title={m.metric_best_map50_95()}
          value={
            best?.map50To95 !== undefined ? (
              <Metric value={best.map50To95} />
            ) : (
              "—"
            )
          }
          facts={[
            ...(best
              ? [m.training_best_fitness_epoch({ epoch: best.epoch })]
              : []),
            ...facts,
            ...outputs.map((item) => (
              <TextLink
                key={item.id}
                render={
                  <Link
                    to="/models/$model"
                    params={{ model: model.id }}
                    search={{
                      tab: "versions",
                      version:
                        item.id === detail.currentVersionId
                          ? undefined
                          : item.id,
                    }}
                  />
                }
              >
                {item.selectedEpoch !== null
                  ? m.training_selected_epoch({
                      version: identifierLabel(item.id),
                      epoch: item.selectedEpoch,
                    })
                  : m.training_hero_published({
                      version: identifierLabel(item.id),
                    })}
              </TextLink>
            )),
          ]}
          aside={
            <ProgressMeter
              label={m.parameter_epochs()}
              count={m.progress_count({ completed: epochs.length, total })}
              value={epochs.length}
              max={total}
            />
          }
        />
      ) : null}
      {epochs.length > 0 ? (
        <PageSection title={m.training_curves()}>
          <Card>
            <EpochCharts
              epochs={epochs}
              total={total}
              markedEpoch={selected ?? best?.epoch ?? null}
            />
          </Card>
        </PageSection>
      ) : live ? (
        <Alert type="info" title={m.training_waiting_first_epoch()} />
      ) : null}
      {children}
      <PageSection title={m.training_parameters_heading()}>
        <Card>
          <ParametersList
            parameters={run.recipe.parameters}
            meta={configMeta}
          />
        </Card>
      </PageSection>
    </Page>
  );
}
