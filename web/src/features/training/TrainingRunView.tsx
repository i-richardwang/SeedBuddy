import { Link } from "@tanstack/react-router";
import {
  ChartLine,
  CircleSlash,
  Pause,
  Play,
  RotateCcw,
  Server,
} from "lucide-react";
import type { ReactNode } from "react";

import { identifierLabel } from "../../domain/identifiers/schema";
import { bestEpoch } from "../../domain/training/metrics";
import type {
  ManagedTrainingDetail,
  TrainingRecordDetail,
} from "../../domain/training/read-model";
import {
  isTrainingRunActive,
  isTrainingRunResumable,
} from "../../domain/training/schema";
import { m } from "../../paraglide/messages";
import { IdentifierName } from "../../ui/IdentifierName";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Card } from "../../ui/kit/Card";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { ProgressMeter } from "../../ui/kit/Progress";
import { StatisticHero } from "../../ui/kit/Statistic";
import { Status } from "../../ui/kit/Status";
import { TextLink } from "../../ui/kit/TextLink";
import { Metric } from "../../ui/Metric";
import { Page, PageSection } from "../../ui/Page";
import { Timestamp } from "../../ui/Timestamp";
import { EpochCharts } from "./EpochCharts";
import { trainingPresetLabel } from "./labels";
import { ParametersList } from "./ParametersList";
import { runPlacement } from "./placement";
import { ResumeTrainingDialog } from "./ResumeTrainingDialog";
import { useTrainingRunControl, useTrainingRunProgress } from "./run-control";
import { TrainingAttempts, TrainingRunAlerts } from "./TrainingAttempts";
import { TrainingRunState } from "./TrainingRunState";

function runHeadline(detail: TrainingRecordDetail): string {
  const date = detail.run.createdAt.slice(0, 10);
  if (detail.kind === "offline") return `${m.training_offline()} · ${date}`;
  const base = detail.presetId
    ? trainingPresetLabel(detail.presetId)
    : detail.run.recipe.baseModel.reference;
  const batch = detail.run.recipe.parameters.batch ?? m.auto_label();
  return `${base} · ${m.parameter_batch()} ${batch} · ${date}`;
}

export function TrainingRunView({
  detail,
  version,
  tag,
}: {
  detail: TrainingRecordDetail;
  version?: string;
  tag?: string;
}) {
  return detail.kind === "managed" ? (
    <ManagedRun detail={detail} version={version} tag={tag} />
  ) : (
    <History
      detail={detail}
      version={version}
      tag={tag}
      status={<Status tone="success">{m.batch_state_done()}</Status>}
    />
  );
}

function ManagedRun({
  detail,
  version,
  tag,
}: {
  detail: ManagedTrainingDetail;
  version?: string;
  tag?: string;
}) {
  useTrainingRunProgress(detail);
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
        <Button
          type="text"
          danger
          icon={CircleSlash}
          disabled={control.busy}
          onClick={control.cancel}
        >
          {m.training_cancel_confirm()}
        </Button>
      ) : null}
    </>
  );

  return (
    <History
      detail={detail}
      version={version}
      tag={tag}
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
  version,
  tag,
  alerts,
  status,
  runActions,
  facts = [],
  placement,
  children,
}: {
  detail: TrainingRecordDetail;
  version?: string;
  tag?: string;
  alerts?: ReactNode;
  status: ReactNode;
  runActions?: ReactNode;
  facts?: ReactNode[];
  placement?: string | null;
  children?: ReactNode;
}) {
  const { run, epochs, model, outputs } = detail;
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
            label: m.model_area_label(),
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
