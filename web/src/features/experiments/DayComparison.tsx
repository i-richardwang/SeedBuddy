import { CircleDot, ImageOff } from "lucide-react";
import { type ReactNode, useState } from "react";

import { countChange } from "../../domain/experiments/cell-reading";
import type {
  DesignObservation,
  RatedDay,
  UnitDetail,
} from "../../domain/experiments/read-model";
import type { Experiment } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Select } from "../../ui/kit/Select";
import { Skeleton } from "../../ui/kit/Skeleton";
import { ToolbarButton } from "../../ui/kit/Toolbar";
import { formatCountChange } from "../../ui/numbers";
import { WorkbenchEmpty, WorkbenchSection } from "../../ui/shell/Workbench";
import {
  ImageViewport,
  type ViewportLink,
} from "../../ui/viewport/ImageViewport";
import { FILL, type RelativeView } from "../../ui/viewport/viewport";
import { UnclearTag } from "../images/unclear";
import { DayClasses } from "./DayClasses";
import { observationLabel } from "./labels";
import { UnitDayCount } from "./UnitDayCount";

type UnitObservation = UnitDetail["observations"][number];

export function referenceDay(
  observations: readonly UnitObservation[],
  inView: string | null,
): string | undefined {
  const at = observations.findIndex((item) => item.observation.id === inView);
  const before = observations.slice(0, Math.max(at, 0)).reverse();
  const after = observations.slice(at + 1);
  return [...before, ...after].find((item) => item.image)?.observation.id;
}

export function DayComparison({
  reference,
  inView,
  observations,
  pending,
  alert,
  onReferenceChange,
  onInViewChange,
}: {
  reference: UnitObservation;
  inView: UnitObservation | undefined;
  observations: readonly UnitObservation[];
  pending: boolean;
  alert?: ReactNode;
  onReferenceChange: (observation: string) => void;
  onInViewChange: (observation: string) => void;
}) {
  const [view, setView] = useState<RelativeView>(FILL);
  const [aligning, setAligning] = useState(true);
  // The dish sits elsewhere in each photo, so both have to know theirs.
  const alignable = Boolean(reference.image?.dish && inView?.image?.dish);
  const aligned = alignable && aligning;
  // A place in the dish and one in the whole photo are not the same coordinates, so a view of one
  // means nothing in the other, whether the toggle or another day brought the change.
  const [viewed, setViewed] = useState(aligned);
  if (viewed !== aligned) {
    setViewed(aligned);
    setView(FILL);
  }
  const link: ViewportLink = { view, onChange: setView };
  const options = (
    days: readonly UnitObservation[],
    other: UnitObservation | undefined,
  ) =>
    days.map(({ observation }) => ({
      value: observation.id,
      label: observationLabel(observation),
      disabled: observation.id === other?.observation.id,
    }));
  return (
    <ComparisonFrame
      start={
        <ComparedDay
          day={reference}
          link={link}
          aligned={aligned}
          pending={pending}
          showZoom={!inView?.image}
        >
          <Select
            aria-label={m.unit_compare_reference()}
            block={false}
            size="small"
            variant="borderless"
            popupWidth="content"
            options={options(
              observations.filter((item) => item.image || item === reference),
              inView,
            )}
            value={reference.observation.id}
            onChange={onReferenceChange}
          />
        </ComparedDay>
      }
      end={
        inView ? (
          <ComparedDay
            day={inView}
            link={link}
            aligned={aligned}
            pending={pending}
            alert={alert}
            controls={
              alignable ? (
                <ToolbarButton
                  render={
                    <ActionIcon
                      icon={CircleDot}
                      size="small"
                      title={m.unit_compare_align_dish()}
                      pressed={aligned}
                      onClick={() => setAligning(!aligning)}
                    />
                  }
                />
              ) : undefined
            }
          >
            <Select
              aria-label={m.observation_list_label()}
              block={false}
              size="small"
              variant="borderless"
              popupWidth="content"
              options={options(
                observations.filter((item) => item.image || item === inView),
                reference,
              )}
              value={inView.observation.id}
              onChange={onInViewChange}
            />
          </ComparedDay>
        ) : (
          <div className="relative flex min-h-0 flex-1">
            {alert ? <ComparisonAlert>{alert}</ComparisonAlert> : null}
            <WorkbenchEmpty icon={ImageOff} title={m.unit_no_image_on_day()} />
          </div>
        )
      }
    />
  );
}

export function DayCountsSection({
  experiment,
  observations,
  reference,
  inView,
  analysis,
}: {
  experiment: Pick<Experiment, "modelId" | "measurement">;
  observations: readonly DesignObservation[];
  reference: UnitObservation;
  inView: UnitObservation | undefined;
  analysis: (day: UnitObservation) => RatedDay;
}) {
  const counted = (day: UnitObservation) => ({
    observation: day.observation,
    reading: analysis(day).reading,
  });
  const change =
    inView &&
    analysis(reference).exclusion === null &&
    analysis(inView).exclusion === null
      ? countChange(counted(reference), counted(inView))
      : null;
  return (
    <WorkbenchSection title={m.counts_label()}>
      <Descriptions justified>
        {[reference, ...(inView ? [inView] : [])].map((day) => (
          <DescriptionsItem
            key={day.observation.id}
            label={
              <>
                {observationLabel(day.observation)}
                <DayClasses
                  observation={day.observation}
                  observations={observations}
                  experiment={experiment}
                />
              </>
            }
          >
            <UnitDayCount
              modelId={experiment.modelId}
              observations={observations}
              cell={{
                image: day.image,
                manual: day.manual,
                ...analysis(day),
              }}
            />
          </DescriptionsItem>
        ))}
        {change === null ? null : (
          <DescriptionsItem label={m.change_label()}>
            {formatCountChange(change)}
          </DescriptionsItem>
        )}
      </Descriptions>
    </WorkbenchSection>
  );
}

export function DayComparisonSkeleton() {
  return (
    <ComparisonFrame
      start={<Skeleton aria-hidden height="auto" radius={0} />}
      end={<Skeleton aria-hidden height="auto" radius={0} />}
    />
  );
}

function ComparisonFrame({ start, end }: { start: ReactNode; end: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col mobile:flex-row">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {start}
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col border-t mobile:border-t-0 mobile:border-s">
        {end}
      </div>
    </div>
  );
}

function ComparisonAlert({ children }: { children: ReactNode }) {
  return (
    <div
      data-alert-surface="floating"
      className="pointer-events-none absolute inset-x-0 top-3 z-float flex justify-center px-3"
    >
      <div className="pointer-events-auto flex w-full max-w-md flex-col gap-2">
        {children}
      </div>
    </div>
  );
}

function ComparedDay({
  day,
  link,
  aligned,
  pending,
  alert,
  controls,
  showZoom = true,
  children,
}: {
  day: UnitObservation;
  link: ViewportLink;
  aligned: boolean;
  pending: boolean;
  alert?: ReactNode;
  controls?: ReactNode;
  showZoom?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <div className="flex h-9 flex-none items-center justify-between gap-2 border-b bg-container px-2">
        {children}
        {day.image?.unclear ? <UnclearTag /> : null}
      </div>
      <div className="relative flex min-h-0 flex-1">
        {alert ? <ComparisonAlert>{alert}</ComparisonAlert> : null}
        {day.image ? (
          <ImageViewport
            image={day.image}
            filename={day.image.filename}
            link={link}
            circle={aligned ? day.image.dish : null}
            pending={pending}
            controls={controls}
            showZoom={showZoom}
          />
        ) : (
          <WorkbenchEmpty icon={ImageOff} title={m.unit_no_image_on_day()} />
        )}
      </div>
    </>
  );
}
