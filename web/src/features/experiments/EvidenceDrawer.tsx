import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Fragment, useState } from "react";

import { countsAlike } from "../../domain/experiments/cell-reading";
import {
  type AbsentUnit,
  type Composition,
  cellAbsence,
} from "../../domain/experiments/composition";
import type {
  TreatmentEvidence,
  UnitEvidence,
} from "../../domain/experiments/evidence";
import { measurementOn, rateKind } from "../../domain/experiments/measurement";
import type {
  DesignObservation,
  Statistic,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
} from "../../domain/experiments/schema";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Drawer } from "../../ui/kit/Drawer";
import { Icon } from "../../ui/kit/Icon";
import { SectionHeader } from "../../ui/kit/SectionHeader";
import { Status } from "../../ui/kit/Status";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { formatList } from "../../ui/lists";
import { formatCount, formatDecimalChange, formatRate } from "../../ui/numbers";
import { DayClasses } from "./DayClasses";
import { KeptEvidence } from "./KeptEvidence";
import {
  absenceNote,
  countedClasses,
  formatStatistic,
  measurementFormula,
  observationLabel,
  readingNotes,
  readingSourceLabel,
  releaseLabel,
  summaryMeasureLabel,
} from "./labels";

/**
 * Everything one number in a summary rests on: its units, their readings, and who left or joined. It
 * shows the evidence by the design it came with, never by that of the page behind it.
 */
export function EvidenceDrawer({
  evidence: {
    design: { experiment, model, observations },
    release,
    treatment,
    observation,
    summary,
    units,
    composition: compositions,
  },
  measure,
  onRefresh,
  open,
  onClose,
}: {
  evidence: TreatmentEvidence;
  measure: SummaryMeasure;
  /** Given when the page behind still shows an earlier result. */
  onRefresh?: () => void;
  open: boolean;
  onClose: () => void;
}) {
  const { modelId } = experiment;
  const measurement = measurementOn(experiment.measurement, observation);
  const statistic = summary[measure];
  const composition = compositions[measure];
  const unconfirmed = units.filter(
    ({ cell }) => cell.reading?.source === "detection",
  ).length;
  return (
    <Drawer
      open={open}
      width={760}
      title={m.experiment_facts_joined({
        first: treatment.name,
        second: observationLabel(observation),
      })}
      onClose={onClose}
    >
      <div className="flex flex-col gap-6">
        {onRefresh ? (
          <Alert
            type="warning"
            title={m.evidence_stale_title()}
            description={m.evidence_stale_description()}
            action={
              <Button size="small" onClick={onRefresh}>
                {m.evidence_stale_refresh()}
              </Button>
            }
          />
        ) : null}
        <section className="flex flex-col gap-3">
          <div className="flex flex-col">
            <Text as="span" size="xs" type="secondary">
              {summaryMeasureLabel(measure, rateKind(measurement))}
            </Text>
            {statistic ? (
              <span className="flex flex-wrap items-baseline gap-x-3">
                <Text
                  as="span"
                  size="xl"
                  weight="semibold"
                  className="tabular-nums"
                >
                  {formatStatistic(statistic, measure)}
                </Text>
                <Text as="span" type="secondary" className="tabular-nums">
                  {m.summary_n({ count: statistic.n })}
                </Text>
              </span>
            ) : (
              <Text as="span" size="lg" type="secondary">
                {m.evidence_nothing_counts()}
              </Text>
            )}
          </div>
          <Descriptions>
            {release ? (
              <DescriptionsItem label={m.release_label()}>
                {releaseLabel(release)}
              </DescriptionsItem>
            ) : null}
            <DescriptionsItem label={m.evidence_per_unit()}>
              {measure === "rate"
                ? measurementFormula(measurement, modelId)
                : countedClasses(measurement.numeratorClasses, modelId)}
            </DescriptionsItem>
            {statistic ? (
              <DescriptionsItem label={m.evidence_mean_label()}>
                {m.evidence_mean_note({ count: statistic.n })}
              </DescriptionsItem>
            ) : null}
          </Descriptions>
          {release && unconfirmed > 0 ? (
            <Text size="xs" type="secondary">
              {m.evidence_unconfirmed({ count: unconfirmed })}
            </Text>
          ) : null}
        </section>

        {composition ? (
          <CompositionSection
            composition={composition}
            experiment={experiment}
            observation={observation}
            observations={observations}
            measure={measure}
          />
        ) : null}

        <section className="flex flex-col gap-3">
          <SectionHeader size="compact" title={m.evidence_units()} />
          <UnitsBehind
            key={`${release?.id}:${treatment.id}:${observation.id}`}
            experiment={experiment}
            classes={release && model.classes}
            observations={observations}
            observation={observation}
            units={units}
            measure={measure}
          />
        </section>
      </div>
    </Drawer>
  );
}

function UnitsBehind({
  experiment: { id: experiment, modelId, measurement },
  classes: keptClasses,
  observations,
  observation,
  units,
  measure,
}: {
  experiment: Experiment;
  /**
   * The model's classes as a release kept them. Its units unfold to what it kept behind them, as those
   * of the experiment may have changed since, or be gone. Null for today's, which open their page.
   */
  classes: readonly string[] | null;
  observations: readonly ExperimentObservation[];
  observation: ExperimentObservation;
  units: readonly UnitEvidence[];
  measure: SummaryMeasure;
}) {
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (unit: string) =>
    setUnfolded((previous) => {
      const next = new Set(previous);
      if (!next.delete(unit)) next.add(unit);
      return next;
    });
  const rows = units.map((item) => ({
    ...item,
    absence: cellAbsence(item.cell, measure),
  }));
  // Those the number rests on come first.
  const ordered = [
    ...rows.filter(({ absence }) => absence === null),
    ...rows.filter(({ absence }) => absence !== null),
  ];
  return (
    <Table
      aria-label={m.evidence_units()}
      size="small"
      empty={
        ordered.length === 0 ? m.experiment_units_empty_treatment() : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableHead fixed="start">{m.experiment_column_unit()}</TableHead>
          <TableHead numeric>{m.evidence_column_fraction()}</TableHead>
          <TableHead numeric>
            {summaryMeasureLabel("rate", rateKind(measurement))}
          </TableHead>
          <TableHead>{m.evidence_column_source()}</TableHead>
          <TableHead>{m.status_label()}</TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {ordered.map(({ unit, cell, absence }) => {
          const { reading, denominator, rate } = cell;
          const notes = [
            ...(rate !== null && rate > 1 ? [m.rate_anomaly()] : []),
            // An unclear photo that is the reason already says so.
            ...readingNotes(cell, observations, modelId).filter(
              (note) =>
                absence === null || note !== absenceNote(absence, observations),
            ),
          ];
          const type = absence ? "tertiary" : undefined;
          const open = unfolded.has(unit.id);
          return (
            <Fragment key={unit.id}>
              <TableRow clickable>
                <TableCell fixed="start" cellSlot="title">
                  {keptClasses ? (
                    <TextLink
                      render={
                        <button
                          type="button"
                          aria-expanded={open}
                          onClick={() => toggle(unit.id)}
                        />
                      }
                    >
                      <span className="inline-flex items-center gap-1 whitespace-nowrap">
                        {unit.code}
                        <Icon icon={open ? ChevronUp : ChevronDown} size={14} />
                      </span>
                    </TextLink>
                  ) : (
                    <TextLink
                      render={
                        <Link
                          to="/experiments/$experiment/$unit"
                          params={{ experiment, unit: unit.id }}
                          search={{ observation: observation.id }}
                        />
                      }
                    >
                      {unit.code}
                    </TextLink>
                  )}
                </TableCell>
                <TableCell numeric className="whitespace-nowrap">
                  <Text as="span" type={type}>
                    {reading ? formatCount(reading.count) : <Absent />}
                    {" / "}
                    {denominator?.count != null ? (
                      formatCount(denominator.count)
                    ) : (
                      <Absent />
                    )}
                  </Text>
                </TableCell>
                <TableCell numeric>
                  {rate === null ? (
                    <Absent />
                  ) : (
                    <Text as="span" type={type}>
                      {formatRate(rate)}
                    </Text>
                  )}
                </TableCell>
                <TableCell>
                  <Sources cell={cell} observations={observations} />
                </TableCell>
                <TableCell>
                  <span className="flex flex-col">
                    {absence ? (
                      <Status
                        tone={
                          absence.reason === "excluded" ||
                          absence.reason === "no_denominator"
                            ? "warning"
                            : "neutral"
                        }
                      >
                        {absenceNote(absence, observations)}
                      </Status>
                    ) : (
                      <Status tone="success">{m.workbook_included()}</Status>
                    )}
                    {notes.map((note) => (
                      <Text key={note} as="span" size="xs" type="warning">
                        {note}
                      </Text>
                    ))}
                  </span>
                </TableCell>
              </TableRow>
              {keptClasses && open ? (
                <TableRow>
                  <TableCell colSpan={5}>
                    <KeptEvidence
                      unit={unit.code}
                      cell={cell}
                      classes={keptClasses}
                      modelId={modelId}
                    />
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}

function Sources({
  cell: { reading, manual, denominator, observation },
  observations,
}: Pick<UnitEvidence, "cell"> & {
  observations: readonly ExperimentObservation[];
}) {
  if (!reading) return <Absent />;
  const source =
    reading.source === "manual" && manual
      ? [
          m.evidence_source_manual({ number: formatCount(manual.number) }),
          ...(manual.recordedBy === null ? [] : [manual.recordedBy]),
        ].join(" · ")
      : readingSourceLabel(reading.source);
  // The day's own total needs no second line: it was read together with the count.
  const elsewhere =
    denominator?.source && denominator.observation !== observation
      ? denominator
      : null;
  const day = observations.find((item) => item.id === elsewhere?.observation);
  return (
    <span className="flex flex-col">
      <span>{source}</span>
      {elsewhere ? (
        <Text as="span" size="xs" type="tertiary">
          {m.evidence_baseline_from({
            source: [
              readingSourceLabel(elsewhere.source!),
              ...(day ? [observationLabel(day)] : []),
            ].join(" · "),
          })}
        </Text>
      ) : null}
    </span>
  );
}

function CompositionSection({
  composition: {
    previousObservation,
    previous,
    current,
    stayed,
    left,
    joined,
    matched,
  },
  experiment,
  observation,
  observations,
  measure,
}: {
  composition: Composition;
  experiment: Experiment;
  observation: DesignObservation;
  observations: readonly DesignObservation[];
  measure: SummaryMeasure;
}) {
  const before = observations.find((day) => day.id === previousObservation);
  if (!before) return null;
  const comparable = countsAlike(before, observation);
  const shifted = left.length + joined.length > 0;
  const absent = (
    units: readonly AbsentUnit[],
    reasonOf: (note: string) => string = (note) => note,
  ) =>
    formatList(
      units.map(({ unit, absence }) =>
        m.composition_absent_unit({
          unit: unit.code,
          reason: reasonOf(absenceNote(absence, observations)),
        }),
      ),
    );
  const title = m.composition_label({ day: observationLabel(before) });
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader size="compact" title={title} />
      <Table aria-label={title} size="small">
        <TableHeader>
          <tr>
            <TableHead className="min-w-44">
              {m.experiment_column_unit()}
            </TableHead>
            {[before, observation].map((day) => (
              <TableHead key={day.id} numeric>
                {observationLabel(day)}
                <DayClasses
                  observation={day}
                  observations={observations}
                  experiment={experiment}
                />
              </TableHead>
            ))}
            <TableHead numeric>{m.change_label()}</TableHead>
          </tr>
        </TableHeader>
        <TableBody>
          <ChangeRow
            label={m.composition_everyone()}
            before={previous}
            after={current}
            comparable={comparable}
            measure={measure}
          />
          {shifted && matched ? (
            <ChangeRow
              label={m.composition_matched()}
              before={matched.previous}
              after={matched.current}
              comparable={comparable}
              measure={measure}
            />
          ) : null}
        </TableBody>
      </Table>
      {shifted ? (
        <Block variant="filled" padding={12} gap={8}>
          <Text size="xs" type="secondary">
            {matched ? m.composition_note() : m.composition_none_matched()}
          </Text>
          <Descriptions>
            {stayed.length > 0 ? (
              <DescriptionsItem
                label={m.composition_stayed({ count: stayed.length })}
              >
                {formatList(stayed.map(({ code }) => code))}
              </DescriptionsItem>
            ) : null}
            {left.length > 0 ? (
              <DescriptionsItem
                label={m.composition_left({ count: left.length })}
              >
                {absent(left)}
              </DescriptionsItem>
            ) : null}
            {joined.length > 0 ? (
              <DescriptionsItem
                label={m.composition_joined({ count: joined.length })}
              >
                {absent(joined, (gap) =>
                  m.unit_baseline_gap_on({
                    day: observationLabel(before),
                    gap,
                  }),
                )}
              </DescriptionsItem>
            ) : null}
          </Descriptions>
        </Block>
      ) : (
        <Text size="xs" type="secondary">
          {m.composition_same({ count: stayed.length })}
        </Text>
      )}
    </section>
  );
}

function ChangeRow({
  label,
  before,
  after,
  comparable,
  measure,
}: {
  label: string;
  before: Statistic;
  after: Statistic;
  /** False when the two days count different classes. */
  comparable: boolean;
  measure: SummaryMeasure;
}) {
  const change = after.mean - before.mean;
  const cell = (statistic: Statistic) => (
    <span className="inline-flex items-baseline gap-2 whitespace-nowrap">
      {formatStatistic(statistic, measure)}
      <Text as="span" size="xs" type="tertiary">
        {m.summary_n({ count: statistic.n })}
      </Text>
    </span>
  );
  return (
    <TableRow>
      <TableCell>{label}</TableCell>
      <TableCell numeric>{cell(before)}</TableCell>
      <TableCell numeric>{cell(after)}</TableCell>
      <TableCell numeric className="whitespace-nowrap">
        {!comparable ? (
          <Absent />
        ) : measure === "rate" ? (
          m.composition_points({
            value: formatDecimalChange(change * 100, 1),
          })
        ) : (
          formatDecimalChange(change, 1)
        )}
      </TableCell>
    </TableRow>
  );
}
