import {
  createFileRoute,
  Link,
  notFound,
  retainSearchParams,
} from "@tanstack/react-router";
import { ChartLine, Server } from "lucide-react";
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
import {
  isTrainingRunActive,
  isTrainingRunResumable,
} from "../../domain/training/schema";
import { modelCrumbs } from "../../features/models/crumbs";
import {
  EpochCharts,
  EpochChartsSkeleton,
} from "../../features/training/EpochCharts";
import {
  ParametersList,
  ParametersListSkeleton,
} from "../../features/training/ParametersList";
import { runPlacement } from "../../features/training/placement";
import { ResumeTrainingDialog } from "../../features/training/ResumeTrainingDialog";
import { useTrainingRunControl } from "../../features/training/run-control";
import { TrainingAttempts } from "../../features/training/TrainingAttempts";
import { TrainingRunMenu } from "../../features/training/TrainingRunMenu";
import { getTrainingRecord } from "../../functions/training";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { Button } from "../../ui/kit/Button";
import { Card } from "../../ui/kit/Card";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { PageHeaderSkeleton } from "../../ui/kit/PageSkeleton";
import { ProgressMeter } from "../../ui/kit/Progress";
import { StatisticHero, StatisticHeroSkeleton } from "../../ui/kit/Statistic";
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
    <History detail={detail} status={m.training_offline()} />
  );
}

function ManagedRun({ detail }: { detail: ManagedTrainingDetail }) {
  const control = useTrainingRunControl(detail);
  const { run } = detail;
  const checkpoint =
    run.checkpoint && (isTrainingRunActive(run) || isTrainingRunResumable(run))
      ? run.checkpoint
      : null;
  return (
    <History
      detail={detail}
      facts={
        checkpoint ? [m.training_hero_saved({ epoch: checkpoint.epoch })] : []
      }
      placement={runPlacement(run)}
      status={
        <TrainingRunMenu
          run={detail.run}
          blocked={detail.blockedByRunId !== null}
          control={control}
        />
      }
    >
      <PageSection title={m.training_attempts()}>
        <TrainingAttempts
          detail={detail}
          control={control}
          empty={<Empty icon={Server} title={m.attempt_empty_title()} />}
        />
      </PageSection>
      {isTrainingRunResumable(detail.run) && (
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
  status,
  facts = [],
  placement,
  children,
}: {
  detail: TrainingRecordDetail;
  status: ReactNode;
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
  return (
    <Page
      title={identifierLabel(run.id)}
      icon={ChartLine}
      status={status}
      actions={
        output &&
        output.id !== detail.currentVersionId && (
          <Button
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
        )
      }
      meta={[
        scope,
        detail.kind === "managed"
          ? m.training_sent_by({ name: detail.senderName ?? m.deleted_user() })
          : null,
        (detail.snapshotArea ?? output?.area) === "dish"
          ? m.version_area_dish()
          : (detail.snapshotArea ?? output?.area) === "image"
            ? m.version_area_image()
            : null,
        run.recipe.baseModel.reference,
        m.training_runtime({
          framework: run.recipe.runtime.framework,
          version: run.recipe.runtime.version,
        }),
        <Timestamp key="created" value={run.createdAt} />,
        ...(placement ? [placement] : []),
      ]}
    >
      <StatisticHero
        title={
          best?.map50To95 !== undefined
            ? m.metric_best_map50_95()
            : m.training_recorded_epochs()
        }
        value={
          best?.map50To95 !== undefined ? (
            <Metric value={best.map50To95} />
          ) : (
            epochs.length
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
                item.id === output?.id ? (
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
                ) : (
                  <Link
                    to="/models/$model/runs/$runId"
                    params={{ model: model.id, runId: run.id }}
                    search={{ version: item.id, tag }}
                  />
                )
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
      <PageSection title={m.training_curves()}>
        {epochs.length ? (
          <Card>
            <EpochCharts
              epochs={epochs}
              total={total}
              markedEpoch={selected ?? best?.epoch ?? null}
            />
          </Card>
        ) : (
          <EmptyPlace variant="outlined">
            <Empty
              icon={ChartLine}
              title={
                live
                  ? m.training_waiting_first_epoch()
                  : m.training_no_epoch_measurements()
              }
              action={
                <Button
                  render={
                    <Link to="/models/$model" params={{ model: model.id }} />
                  }
                >
                  {m.model_open()}
                </Button>
              }
            />
          </EmptyPlace>
        )}
      </PageSection>
      {children}
      <PageSection title={m.training_parameters_heading()}>
        <Card>
          <ParametersList parameters={run.recipe.parameters} />
        </Card>
      </PageSection>
    </Page>
  );
}
