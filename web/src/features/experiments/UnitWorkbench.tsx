import { Link, linkOptions } from "@tanstack/react-router";
import {
  Columns2,
  ImageOff,
  ImageUp,
  PencilLine,
  TrendingDown,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useState } from "react";

import { sourceInstances } from "../../domain/annotation/readings";
import type { ModelTag } from "../../domain/corpus/schema";
import { isDoubtful } from "../../domain/detection/uncertainty";
import {
  analysisFrame,
  countUncertainty,
  denominatorDays,
} from "../../domain/experiments/analysis";
import {
  cellReadingFromImage,
  imageReview,
} from "../../domain/experiments/cell-reading";
import { unitIsOnBench } from "../../domain/experiments/culture-events";
import {
  measurementOn,
  numeratorCounting,
  rateKind,
  requiredManualClasses,
} from "../../domain/experiments/measurement";
import type {
  ObservationImageCell,
  RatedDay,
  UnitDetail,
  UnitNavigationEntry,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import type {
  ExperimentObservation,
  ObservationImageRef,
} from "../../domain/experiments/schema";
import {
  createImageAnalysisRetry,
  getObservationImageStamp,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";
import { useStep } from "../../ui/hooks/useStep";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import {
  Descriptions,
  DescriptionsItem,
  DescriptionsSkeleton,
} from "../../ui/kit/Descriptions";
import { HelpTip } from "../../ui/kit/HelpTip";
import { Icon } from "../../ui/kit/Icon";
import { Skeleton } from "../../ui/kit/Skeleton";
import { StatusDot } from "../../ui/kit/Status";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { countedClassesLabel } from "../../ui/model-names";
import { formatCountChange, formatRate } from "../../ui/numbers";
import { Stepper } from "../../ui/Stepper";
import { ShellActions } from "../../ui/shell/Shell";
import {
  Workbench,
  WorkbenchAlert,
  WorkbenchEmpty,
  WorkbenchFooter,
  WorkbenchInspector,
  WorkbenchSection,
  WorkbenchSectionSkeleton,
  WorkbenchSkeleton,
} from "../../ui/shell/Workbench";
import { ImageViewport } from "../../ui/viewport/ImageViewport";
import { DetectionLayer } from "../annotation/box-layers";
import {
  ImageSubject,
  ImageWorkbenchSkeleton,
} from "../annotation/ImageWorkbench";
import { useWorkbenchKeys } from "../annotation/keys";
import type { ImageWorkbenchMenuControls } from "../annotation/types";
import { NoVersionAlert } from "../models/NoVersionAlert";
import { CultureMenu } from "./CultureMenu";
import {
  DayComparison,
  DayComparisonSkeleton,
  DayCountsSection,
  referenceDay,
} from "./DayComparison";
import { EnterManualReadingsDialog } from "./EnterManualReadingsDialog";
import {
  countDropNote,
  cultureEventLabel,
  exclusionNote,
  imageReviewLabel,
  imageReviewTone,
  observationLabel,
  rateLabel,
  uncertaintyNote,
} from "./labels";
import { ManualHistory } from "./ManualHistory";
import { TreatmentName } from "./TreatmentName";
import { UnitBaselineValue } from "./UnitBaseline";
import { UnitDayCount } from "./UnitDayCount";
import {
  denominatorSetting,
  UnitDenominatorDialog,
} from "./UnitDenominatorDialog";
import { UnitMenu } from "./UnitMenu";
import { UnitPhotoDialog } from "./UnitPhotoDialog";

interface DayNotice {
  type: "info" | "warning";
  text: string;
  wantsManualAction: boolean;
}

export function UnitWorkbench({
  series,
  tags,
  table,
  compare,
  pendingQueue,
  onCompareChange,
}: {
  series: UnitDetail;
  tags: ModelTag[];
  table: UnitPageRequest;
  compare?: string;
  pendingQueue?: {
    previous: { unit: string; observation: string } | null;
    next: { unit: string; observation: string } | null;
    nextPending: { unit: string; observation: string } | null;
    position: { index: number; total: number };
  } | null;
  onCompareChange: (observation: string | undefined) => void;
}) {
  const { experiment, unit, treatments, navigation, shown, analysis } = series;

  const active = experiment.archivedAt === null;
  useRefreshOnChange(
    () => getObservationImageStamp({ data: shown!.ref }),
    shown?.stamp ?? null,
    5000,
    active &&
      shown !== null &&
      ((shown.canInfer &&
        shown.review.detection === null &&
        !shown.review.complete &&
        shown.failure === null) ||
        shown.review.progress !== null ||
        ("area" in shown.model &&
          shown.model.area === "dish" &&
          shown.dish?.status === "pending")),
  );

  const treatment = treatments.find((item) => item.id === unit.treatment)!;
  const title = m.unit_title({
    code: unit.code,
    experiment: experiment.name,
  });
  const observations = series.observations.map((item) => item.observation);
  const denominators = denominatorDays(
    unit.events,
    series.observations,
    analysisFrame(experiment, observations),
  );
  const denominator = denominatorSetting(experiment.measurement, observations);
  const at = series.observations.findIndex(
    (item) => item.observation.id === series.observation,
  );
  const inView = series.observations[at];
  const measurement = inView
    ? measurementOn(experiment.measurement, inView.observation)
    : experiment.measurement;
  const day = analysis.days[at];
  const editable =
    active &&
    inView &&
    unitIsOnBench(unit.events, observations, inView.observation);
  const [dialog, setDialog] = useState<
    "manual" | "photo" | "denominator" | null
  >(null);
  const close = () => setDialog(null);
  const manualAction = editable && (
    <Button size="small" onClick={() => setDialog("manual")}>
      {inView.manual ? m.unit_manual_edit() : m.manual_readings_enter()}
    </Button>
  );
  const uncertainty = day && countUncertainty(day, inView?.image ?? null);
  const manualUnanswered = Boolean(
    inView?.manual && day?.reading?.source !== "manual",
  );
  const reference = series.observations.find(
    (item) => item.observation.id === compare,
  );

  // Consolidate canvas alerts to at most one top banner; unclear exclusion on an
  // active image stays in the inspector because WorkbenchStatus already tags it.
  const operationalAlert =
    !reference && active && shown?.canInfer && shown.failure ? (
      <Alert
        key="failure"
        type="error"
        title={m.unit_detection_failed()}
        detail={shown.failure.error ?? undefined}
        action={<RetryButton image={shown.ref} />}
      />
    ) : active && shown && !shown.canInfer ? (
      <NoVersionAlert key="no-version" model={experiment.modelId} />
    ) : null;

  const notices: DayNotice[] = [];
  if (manualUnanswered) {
    notices.push({
      type: "warning",
      text: m.experiment_cell_manual_unanswered(),
      wantsManualAction: true,
    });
  }
  if (day?.unfoundClasses.length) {
    notices.push({
      type: "warning",
      text: m.experiment_cell_unfound({
        classes: countedClassesLabel(day.unfoundClasses, experiment.modelId),
      }),
      wantsManualAction: true,
    });
  }
  if (day?.exclusion) {
    notices.push({
      type: "warning",
      text: exclusionNote(day.exclusion),
      wantsManualAction: day.exclusion.reason === "unclear",
    });
  }
  if (day?.reading?.source === "manual" && shown) {
    notices.push({
      type: "info",
      text: m.unit_manual_override({ count: day.reading.count }),
      wantsManualAction: true,
    });
  }

  // Keep unclear exclusion in the inspector when it is the sole notice on an active image.
  const suppressUnclearOverlay =
    Boolean(shown && active && !reference && shown.unclear) &&
    notices.length === 1 &&
    day?.exclusion?.reason === "unclear";

  const analyticalAlert =
    !operationalAlert && notices.length > 0 && !suppressUnclearOverlay ? (
      <Alert
        key="notice"
        type={
          notices.some((item) => item.type === "warning") ? "warning" : "info"
        }
        title={notices[0]!.text}
        description={
          notices.length > 1 ? (
            <span className="flex flex-col gap-1">
              {notices.slice(1).map((item) => (
                <span key={item.text}>{item.text}</span>
              ))}
            </span>
          ) : undefined
        }
        action={
          notices.some((item) => item.wantsManualAction)
            ? manualAction
            : undefined
        }
      />
    ) : null;

  const alert = operationalAlert ?? analyticalAlert ?? undefined;
  const inspectorNotices =
    operationalAlert || suppressUnclearOverlay ? notices : [];

  const dialogs = (
    <>
      {editable ? (
        <>
          <EnterManualReadingsDialog
            experiment={experiment}
            observation={inView.observation}
            treatments={[treatment]}
            entry={{
              treatment: treatment.id,
              rows: [
                {
                  unit,
                  manual: inView.manual,
                  photographed: cellReadingFromImage(
                    inView.image,
                    numeratorCounting(experiment.measurement),
                  ),
                },
              ],
            }}
            open={dialog === "manual"}
            onClose={close}
          />
          <UnitPhotoDialog
            experiment={experiment.id}
            observation={inView.observation.id}
            unit={unit.id}
            photo={null}
            open={dialog === "photo"}
            onClose={close}
          />
        </>
      ) : null}
      {active ? (
        <UnitDenominatorDialog
          experiment={experiment}
          choice={{ units: [unit] }}
          observations={observations}
          days={denominators}
          open={dialog === "denominator"}
          onClose={close}
          onDone={close}
        />
      ) : null}
    </>
  );
  const unitSection = (
    <WorkbenchSection title={m.experiment_column_unit()} badge={unit.code}>
      <Descriptions>
        <DescriptionsItem label={m.treatment_label()}>
          <TreatmentName treatment={treatment} />
        </DescriptionsItem>
        <DescriptionsItem label={m.unit_culture_status()}>
          <CultureMenu
            readOnly={!active}
            defaultObservationId={series.observation ?? undefined}
            experiment={experiment.id}
            unit={unit}
            observations={observations}
          />
        </DescriptionsItem>
        {day &&
          inView &&
          (!shown ||
            !active ||
            day.reading?.source === "manual" ||
            day.exclusion !== null) && (
            <DescriptionsItem label={m.summary_measure_count()}>
              <UnitDayCount
                modelId={experiment.modelId}
                observations={observations}
                cell={{ ...day, image: inView.image, manual: inView.manual }}
              />
            </DescriptionsItem>
          )}
        {day?.reading && day.countDrop && (
          <DescriptionsItem label={m.change_label()}>
            <Text
              as="span"
              type="warning"
              className="inline-flex items-center gap-1 tabular-nums"
            >
              <span>
                {formatCountChange(
                  day.reading.count - day.countDrop.previousCount,
                )}
              </span>
              <Icon icon={TrendingDown} size={12} />
              <span>{countDropNote(day.countDrop, observations)}</span>
            </Text>
          </DescriptionsItem>
        )}
        {uncertainty && (
          <DescriptionsItem label={m.unit_confidence_label()}>
            <Text
              as="span"
              type={isDoubtful(uncertainty) ? "warning" : undefined}
            >
              {uncertaintyNote(uncertainty)}
            </Text>
          </DescriptionsItem>
        )}
        {series.records.length > 0 && (
          <DescriptionsItem label={m.unit_recorded_by()}>
            <span className="flex flex-col">
              {series.records.map(({ record, recordedBy }) => (
                <span key={record}>
                  {m.unit_recorded_by_value({
                    name: recordedBy,
                    record:
                      record === "count"
                        ? m.manual_readings_label()
                        : cultureEventLabel(record),
                  })}
                </span>
              ))}
            </span>
          </DescriptionsItem>
        )}
        {day?.rate != null && (
          <DescriptionsItem label={rateLabel(rateKind(experiment.measurement))}>
            <Text
              as="span"
              type={day.rate > 1 ? "warning" : undefined}
              className="inline-flex items-center gap-1 tabular-nums"
            >
              <span>{formatRate(day.rate)}</span>
              {day.rate > 1 ? (
                <>
                  <Icon icon={TriangleAlert} size={12} />
                  <span>{m.rate_anomaly()}</span>
                </>
              ) : null}
            </Text>
          </DescriptionsItem>
        )}
        {denominator && (
          <DescriptionsItem label={denominator.label}>
            <UnitBaselineValue
              baseline={analysis.baseline}
              observations={observations}
              onClick={
                active && denominator.unavailable === null
                  ? () => setDialog("denominator")
                  : undefined
              }
            />
          </DescriptionsItem>
        )}
      </Descriptions>
      {series.manualHistory.length > 0 ? (
        <ManualHistory history={series.manualHistory} experiment={experiment} />
      ) : null}
      {inspectorNotices.length > 0 ? (
        <div className="flex flex-col items-start gap-2 border-t pt-2">
          {inspectorNotices.map((item) => (
            <Text
              key={item.text}
              size="xs"
              type={item.type === "warning" ? "warning" : "secondary"}
            >
              {item.text}
            </Text>
          ))}
          {inspectorNotices.some((item) => item.wantsManualAction)
            ? manualAction
            : null}
        </div>
      ) : null}
    </WorkbenchSection>
  );
  const technicalFacts = shown ? (
    <DescriptionsItem label={m.image_dimensions_label()}>
      {m.image_dimensions_value({
        width: shown.review.width,
        height: shown.review.height,
      })}
    </DescriptionsItem>
  ) : undefined;

  const photographed = series.observations.filter((item) => item.image);
  const days = series.observations.filter(
    (item) => item.observation.id !== compare,
  );
  const picturesOf = useCallback(
    (loaderData: unknown) => framedPictures(loaderData, compare),
    [compare],
  );
  const { pending, step, warm } = useStep(picturesOf);
  const unitTarget = (target: UnitNavigationEntry | null) =>
    target
      ? linkOptions({
          to: "/experiments/$experiment/$unit",
          params: { experiment: experiment.id, unit: target.id },
          search: {
            observation: series.observation ?? undefined,
            compare,
          },
        })
      : undefined;
  const photoTarget = (photo: { unit: string; observation: string } | null) =>
    photo
      ? linkOptions({
          to: "/experiments/$experiment/$unit",
          params: { experiment: experiment.id, unit: photo.unit },
          search: {
            queue: "pending",
            observation: photo.observation,
            treatment: undefined,
          },
        })
      : undefined;
  const previousTarget = pendingQueue
    ? photoTarget(pendingQueue.previous)
    : unitTarget(navigation.previous);
  const nextTarget = pendingQueue
    ? photoTarget(pendingQueue.next)
    : unitTarget(navigation.next);
  const dayAt = days.findIndex(
    (item) => item.observation.id === series.observation,
  );
  const dayTarget = (observation: string | undefined) =>
    observation === undefined
      ? undefined
      : linkOptions({
          to: "/experiments/$experiment/$unit",
          params: { experiment: experiment.id, unit: unit.id },
          search: {
            observation,
            compare,
            queue: undefined,
          },
        });
  const neighbors = [
    previousTarget,
    nextTarget,
    dayTarget(days[dayAt - 1]?.observation.id),
    dayTarget(days[dayAt + 1]?.observation.id),
  ];
  const warmNeighbors = useEffectEvent(() => {
    for (const target of neighbors) if (target) void warm(target);
  });
  useEffect(() => warmNeighbors(), [unit.id, series.observation]);
  const toward = (target: (typeof neighbors)[number]) =>
    target ? () => step(target) : undefined;
  const toUnit = (target: UnitNavigationEntry | null) =>
    toward(unitTarget(target));
  const toDay = (observation: string | undefined) =>
    toward(dayTarget(observation));
  const previousUnit = toward(previousTarget);
  const nextUnit = toward(nextTarget);
  const toggleCompare =
    reference || photographed.length > 1
      ? () =>
          onCompareChange(
            reference
              ? undefined
              : referenceDay(series.observations, series.observation),
          )
      : undefined;
  useWorkbenchKeys({
    ArrowLeft: previousUnit,
    ArrowRight: nextUnit,
    ArrowUp: toDay(days[dayAt - 1]?.observation.id),
    ArrowDown: toDay(days[dayAt + 1]?.observation.id),
    c: toggleCompare,
  });

  const unitMenu = (controls?: ImageWorkbenchMenuControls) => (
    <UnitMenu
      disabled={controls?.disabled}
      extraItems={controls?.extraItems}
      experiment={experiment}
      unit={unit}
      treatments={treatments}
      observations={observations}
      denominators={denominators}
      canRemove={series.removable}
      image={shown}
      tags={tags}
      table={table}
      hasManual={Boolean(inView?.manual)}
      onManualCount={editable ? () => setDialog("manual") : undefined}
    />
  );
  const steps = (
    <WorkbenchFooter
      label={pendingQueue ? m.ai_pending_images_tab() : m.unit_steps()}
    >
      <div className="flex flex-none items-center gap-3">
        <Stepper
          label={pendingQueue ? m.to_review_label() : m.units_label()}
          previous={{
            label: pendingQueue ? m.image_previous() : m.unit_previous(),
            hotkey: "←",
            onClick: previousUnit,
          }}
          next={{
            label: pendingQueue ? m.image_next() : m.unit_next(),
            hotkey: "→",
            onClick: nextUnit,
          }}
        >
          {m.ui_step_position(
            pendingQueue?.position ?? {
              index: navigation.position,
              total: navigation.total,
            },
          )}
        </Stepper>
        {!pendingQueue && navigation.toReview > 0 ? (
          <HelpTip
            title={
              navigation.treatment
                ? m.unit_unreviewed_tooltip_treatment()
                : m.unit_unreviewed_tooltip()
            }
          >
            {m.unit_unreviewed_count({ count: navigation.toReview })}
          </HelpTip>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-start self-stretch overflow-x-auto px-1">
        {reference ? null : days.length === 1 ? (
          <Text
            as="span"
            size="xs"
            type="secondary"
            className="ms-auto whitespace-nowrap"
          >
            {observationLabel(days[0].observation)}
          </Text>
        ) : days.length > 1 ? (
          <div className="ms-auto flex flex-none items-center">
            <ToggleGroup
              aria-label={m.observation_list_label()}
              value={series.observation ?? undefined}
              options={days.map((item) => ({
                value: item.observation.id,
                label: observationLabel(item.observation),
                // Status transitions animate within a single unit.
                mark: item.image ? (
                  <ReviewDot
                    key={unit.id}
                    image={item.image}
                    day={analysis.days[series.observations.indexOf(item)]!}
                    observations={observations}
                  />
                ) : undefined,
              }))}
              onChange={(observation) => void toDay(observation)?.()}
            />
          </div>
        ) : null}
      </div>
      {toggleCompare ? (
        <ActionIcon
          className="flex-none"
          icon={Columns2}
          size="small"
          title={m.unit_compare()}
          tooltipProps={{ hotkey: "c" }}
          pressed={reference !== undefined}
          onClick={toggleCompare}
        />
      ) : null}
    </WorkbenchFooter>
  );

  if (reference) {
    return (
      <Workbench title={title}>
        {steps}
        {dialogs}
        {active ? <ShellActions>{unitMenu()}</ShellActions> : null}
        <WorkbenchInspector>
          <DayCountsSection
            experiment={experiment}
            observations={observations}
            reference={reference}
            inView={inView}
            analysis={(day) => analysis.days[series.observations.indexOf(day)]!}
          />
          {unitSection}
        </WorkbenchInspector>
        <DayComparison
          // Reset zoom/pan state when switching units.
          key={unit.id}
          reference={reference}
          inView={inView}
          observations={series.observations}
          pending={pending}
          alert={alert}
          onReferenceChange={onCompareChange}
          onInViewChange={(observation) => void toDay(observation)?.()}
        />
      </Workbench>
    );
  }

  if (!shown?.dish || !("area" in shown.model)) {
    const image = inView?.image;
    return (
      <Workbench title={title}>
        {steps}
        {dialogs}
        {active ? <ShellActions>{unitMenu()}</ShellActions> : null}
        {alert && <WorkbenchAlert>{alert}</WorkbenchAlert>}
        <WorkbenchInspector>
          {unitSection}
          {technicalFacts ? (
            <WorkbenchSection title={m.details_label()} collapsible>
              <Descriptions>{technicalFacts}</Descriptions>
            </WorkbenchSection>
          ) : null}
        </WorkbenchInspector>
        {shown && image ? (
          <ImageViewport
            image={image}
            filename={shown.review.filename}
            pending={pending}
          >
            <DetectionLayer
              image={image}
              classes={shown.model.classes}
              instances={
                sourceInstances(
                  shown.review,
                  shown.review.complete ? "review" : "detection",
                ) ?? []
              }
            />
          </ImageViewport>
        ) : (
          <WorkbenchEmpty
            icon={ImageOff}
            action={
              !inView && active ? (
                <Button
                  render={
                    <Link
                      to="/experiments/$experiment"
                      params={{ experiment: experiment.id }}
                    />
                  }
                >
                  {m.unit_go_to_experiment()}
                </Button>
              ) : inView && editable ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="primary"
                    icon={ImageUp}
                    onClick={() => setDialog("photo")}
                  >
                    {m.unit_add_photo()}
                  </Button>
                  <Button icon={PencilLine} onClick={() => setDialog("manual")}>
                    {inView.manual
                      ? m.unit_manual_edit()
                      : m.manual_readings_enter()}
                  </Button>
                </div>
              ) : undefined
            }
            title={
              !inView ? m.unit_no_observations() : m.unit_no_image_on_day()
            }
            description={
              !inView
                ? m.unit_no_observations_description()
                : inView.manual && day?.reading
                  ? m.unit_counted_on_day({ count: day.reading.count })
                  : editable
                    ? m.unit_no_image_on_day_description()
                    : undefined
            }
          />
        )}
      </Workbench>
    );
  }

  return (
    <Workbench title={title}>
      {steps}
      {dialogs}
      <ImageSubject
        key={`${shown.model.id}:${shown.review.ref.digest}`}
        model={shown.model}
        review={shown.review}
        dish={shown.dish}
        unclear={shown.unclear}
        onNext={
          pendingQueue
            ? toward(photoTarget(pendingQueue.nextPending))
            : toUnit(navigation.nextToReview)
        }
        stepping={pending}
        context={{
          queue: !!pendingQueue,
          menu: unitMenu,
          counted: measurement.numeratorClasses,
          used: requiredManualClasses(measurement, shown.observation),
          alert,
          sections: unitSection,
          facts: technicalFacts,
          detailsCollapsible: true,
        }}
      />
    </Workbench>
  );
}

export function UnitWorkbenchSkeleton({
  comparing = false,
}: {
  comparing?: boolean;
}) {
  if (comparing) {
    return (
      <WorkbenchSkeleton
        actions={<Skeleton.Button icon size="small" />}
        subject={<DayComparisonSkeleton />}
      >
        <WorkbenchSectionSkeleton>
          <DescriptionsSkeleton justified rows={3} />
        </WorkbenchSectionSkeleton>
        <WorkbenchSectionSkeleton>
          <DescriptionsSkeleton rows={4} />
        </WorkbenchSectionSkeleton>
      </WorkbenchSkeleton>
    );
  }
  return (
    <ImageWorkbenchSkeleton
      actions={<Skeleton.Button icon size="small" />}
      sections={
        <WorkbenchSectionSkeleton>
          <DescriptionsSkeleton rows={4} />
        </WorkbenchSectionSkeleton>
      }
      facts={1}
    />
  );
}

function framedPictures(
  loaderData: unknown,
  compare: string | undefined,
): string[] {
  const series = loaderData as UnitDetail | undefined;
  if (!series) return [];
  return series.observations.flatMap(({ observation, image }) =>
    image &&
    (observation.id === series.observation || observation.id === compare)
      ? [image.digest]
      : [],
  );
}

/** Marks each day's review, and among the unreviewed ones those worth checking first. */
function ReviewDot({
  image,
  day,
  observations,
}: {
  image: ObservationImageCell;
  day: RatedDay;
  observations: readonly ExperimentObservation[];
}) {
  const review = imageReview(image);
  const uncertainty = countUncertainty(day, image);
  const doubts =
    review === "reviewed"
      ? []
      : [
          ...(day.countDrop
            ? [countDropNote(day.countDrop, observations)]
            : []),
          ...(uncertainty && isDoubtful(uncertainty)
            ? [uncertaintyNote(uncertainty)]
            : []),
        ];
  return (
    <StatusDot
      tone={doubts.length ? "warning" : imageReviewTone(review)}
      label={[imageReviewLabel(review), ...doubts].join(" · ")}
    />
  );
}

function RetryButton({ image }: { image: ObservationImageRef }) {
  const action = useAsyncAction();
  return (
    <Button
      size="small"
      loading={action.busy}
      onClick={() => {
        void action.run(
          () => createImageAnalysisRetry({ data: image }),
          m.unit_photo_not_recounted(),
          { onSuccess: () => toast.success(m.unit_photo_count_queued()) },
        );
      }}
    >
      {m.unit_retry()}
    </Button>
  );
}
