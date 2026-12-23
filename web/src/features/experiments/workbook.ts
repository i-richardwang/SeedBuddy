import { parseDate } from "@internationalized/date";

import { denominatorGap } from "../../domain/experiments/analysis";
import {
  latestCultureEvent,
  observationOrdinals,
} from "../../domain/experiments/culture-events";
import {
  type BaselineMode,
  rateKind,
} from "../../domain/experiments/measurement";
import type {
  ExperimentRecords,
  ExperimentSummary,
  SheetCell,
  SheetRow,
  Statistic,
} from "../../domain/experiments/read-model";
import type { ReleaseStamp } from "../../domain/experiments/releases";
import {
  type CalendarDay,
  type Experiment,
  formatFactor,
} from "../../domain/experiments/schema";
import { sheetRows } from "../../domain/experiments/sheet";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { recordsSummary } from "../../domain/experiments/summary";
import {
  blankCell,
  type CellStyle,
  countCell,
  dateCell,
  decimalCell,
  ratioCell,
  spreadsheetFilename,
  textCell,
  type Workbook,
  type WorkbookCell,
  type WorkbookSheet,
} from "../../lib/spreadsheet/workbook";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import { countedClassesLabel, modelName } from "../../ui/model-names";
import { formatUtcTimestamp } from "../../ui/Timestamp";
import {
  baselineGapLabel,
  cultureEventLabel,
  exclusionNote,
  measurementFormula,
  rateNote,
  releaseFileSuffix,
  releaseLabel,
  summaryMeasureLabel,
} from "./labels";

export function experimentWorkbookFilename(
  experiment: Experiment,
  release: ReleaseStamp | null = null,
): string {
  return spreadsheetFilename(
    experiment.name,
    m.experiments_label(),
    "xlsx",
    releaseFileSuffix(release),
  );
}

/** The records of an experiment as it reads now, or as one of its releases froze them. */
export function experimentWorkbook(
  source: ExperimentRecords,
  exportedOn: CalendarDay,
  release: ReleaseStamp | null = null,
): Workbook {
  const units = sheetRows(source);
  const summary = recordsSummary(source, units);
  const preamble = [
    [textCell(source.experiment.name, { strong: true })],
    ...provenance(source, exportedOn, release),
    [],
  ];
  const unitSheet = (measure: SummaryMeasure) =>
    unitWorkbookSheet(source, units, measure, preamble);
  return {
    sheets: [
      unitSheet("count"),
      unitSheet("rate"),
      summaryWorkbookSheet(source, summary, preamble),
    ],
  };
}

interface DenominatorColumn {
  heading: string;
  width: number;
  value: (row: SheetRow) => WorkbookCell;
}

/** The denominator each unit's rates share, in the columns its kind needs. */
function denominatorColumns(
  mode: BaselineMode,
  days: ReadonlyMap<string, { observedOn: CalendarDay }>,
): DenominatorColumn[] {
  const count = ({ baseline }: SheetRow) =>
    baseline?.count == null ? blankCell : countCell(baseline.count);
  switch (mode) {
    case "measured_day":
      return [
        {
          heading: m.workbook_custom_baseline(),
          width: 20,
          value: ({ unit }) =>
            unit.baseline
              ? calendarCell(days.get(unit.baseline)!.observedOn)
              : blankCell,
        },
        { heading: m.unit_baseline(), width: 14, value: count },
      ];
    case "fixed_count":
      return [{ heading: m.unit_initial_count(), width: 14, value: count }];
    case "same_day":
      return [];
  }
}

/** Why a valid count has no rate, naming the day at fault when it is another one. */
function rateGapNote(
  cell: SheetCell,
  days: ReadonlyMap<string, { observedOn: CalendarDay }>,
): string | null {
  const gap = denominatorGap(cell);
  if (gap === null) return null;
  const day = cell.denominator!.observation;
  return day === null || day === cell.observation
    ? baselineGapLabel(gap)
    : m.unit_baseline_gap_on({
        day: formatDay(days.get(day)!.observedOn),
        gap: baselineGapLabel(gap),
      });
}

function unitWorkbookSheet(
  source: ExperimentRecords,
  units: SheetRow[],
  measure: SummaryMeasure,
  preamble: WorkbookCell[][],
): WorkbookSheet {
  const { experiment, observations, treatments, model } = source;
  const byTreatment = new Map(
    treatments.map((treatment) => [treatment.id, treatment]),
  );
  const ordinals = observationOrdinals(observations);
  const byDay = new Map(observations.map((day) => [day.id, day]));
  const denominator = denominatorColumns(
    experiment.measurement.baselineMode,
    byDay,
  );
  const design = [
    m.treatment_label(),
    m.treatment_factor_label(),
    m.workbook_treatment_note(),
    m.experiment_column_unit(),
    m.unit_culture_status(),
    ...denominator.map(({ heading }) => heading),
  ];
  const rows = [
    ...preamble,
    [
      ...design.map(headingCell),
      ...observations.flatMap((day) => [
        calendarCell(day.observedOn, { strong: true }),
        headingCell(m.status_label()),
      ]),
    ],
    ...(observations.some((day) => day.note)
      ? [
          [
            ...design.map(() => blankCell),
            ...observations.flatMap((day) => [blankCell, fieldCell(day.note)]),
          ],
        ]
      : []),
  ];
  const stickyRows = rows.length;
  for (const row of units) {
    const { unit, cells } = row;
    const treatment = byTreatment.get(unit.treatment)!;
    const status = latestCultureEvent(unit.events, ordinals);
    rows.push([
      textCell(treatment.name),
      fieldCell(formatFactor(treatment.factor)),
      fieldCell(treatment.note),
      textCell(unit.code),
      textCell(status ? cultureEventLabel(status.type) : m.active_label()),
      ...denominator.map(({ value }) => value(row)),
      ...cells.flatMap((cell) => {
        const status = readingStatus(cell, model.id);
        if (measure === "rate") {
          if (cell.rate !== null && cell.rate > 1)
            status.push(m.rate_anomaly());
          const gap = rateGapNote(cell, byDay);
          if (gap !== null) status.push(gap);
        }
        const value =
          measure === "count"
            ? cell.reading && !cell.exclusion
              ? countCell(cell.reading.count)
              : blankCell
            : cell.rate === null
              ? blankCell
              : ratioCell(cell.rate);
        const note = status.join(" · ");
        return [
          value,
          note
            ? textCell(note, cell.unfoundClasses.length ? { note } : {})
            : blankCell,
        ];
      }),
    ]);
  }
  return {
    name:
      measure === "count"
        ? m.workbook_records()
        : rateKind(experiment.measurement) === "rate"
          ? m.workbook_rates()
          : m.visible_proportion_label(),
    columns: [
      22,
      16,
      32,
      16,
      18,
      ...denominator.map(({ width }) => width),
      ...observations.flatMap(() => [22, 42]),
    ].map((width) => ({ width })),
    rows,
    stickyRows,
    stickyColumns: 4,
  };
}

function summaryWorkbookSheet(
  source: ExperimentRecords,
  summary: ExperimentSummary,
  preamble: WorkbookCell[][],
): WorkbookSheet {
  const { experiment, observations } = source;
  const treatments = new Map(
    source.treatments.map((treatment) => [treatment.id, treatment]),
  );
  const days = new Map(observations.map((day) => [day.id, day]));
  const headings = [
    m.treatment_label(),
    m.observation_date_label(),
    m.note_label(),
    m.version_dialog_metric(),
    m.summary_column_n(),
    m.summary_column_mean(),
    m.summary_column_sd(),
    m.summary_column_se(),
  ];
  const rows = [...preamble, headings.map(headingCell)];
  const stickyRows = rows.length;
  for (const stats of summary.cells) {
    const treatment = treatments.get(stats.treatment)!;
    const day = days.get(stats.observation)!;
    for (const measure of ["count", "rate"] as const) {
      rows.push([
        textCell(treatment.name),
        calendarCell(day.observedOn),
        fieldCell(day.note),
        textCell(summaryMeasureLabel(measure, summary.rateKind)),
        ...statisticCells(stats[measure], measure),
      ]);
    }
  }
  rows.push(
    [],
    [textCell(m.workbook_note_statistics())],
    [textCell(rateNote(experiment.measurement.baselineMode))],
  );
  for (const unit of summary.unrated)
    rows.push([
      textCell(m.summary_unrated_title()),
      textCell(unit.code),
      textCell(baselineGapLabel(unit.gap)),
    ]);
  return {
    name: m.experiment_summary(),
    columns: [22, 18, 32, 18, 8, 14, 14, 14].map((width) => ({ width })),
    rows,
    stickyRows,
    stickyColumns: 1,
  };
}

function headingCell(name: string) {
  return textCell(name, { strong: true });
}

function readingStatus(cell: SheetCell, modelId: string): string[] {
  const notes: string[] = [];
  if (cell.exclusion) notes.push(exclusionNote(cell.exclusion));
  if (cell.image?.unclear && cell.exclusion?.reason !== "unclear")
    notes.push(m.unclear_label());
  if (cell.manual && cell.reading?.source !== "manual")
    notes.push(m.experiment_cell_manual_unanswered());
  if (cell.unfoundClasses.length)
    notes.push(
      `⚠ ${m.experiment_cell_unfound({ classes: countedClassesLabel(cell.unfoundClasses, modelId) })}`,
    );
  if (cell.reading)
    notes.push(
      cell.reading.source === "manual"
        ? m.experiment_cell_manual()
        : cell.reading.source === "review"
          ? m.reviewed_label()
          : m.workbook_detection(),
    );
  else if (cell.image && !cell.unfoundClasses.length)
    notes.push(
      cell.image.state === "failed"
        ? m.failed_label()
        : cell.image.state === "pending"
          ? m.experiment_cell_waiting()
          : m.unit_baseline_gap_unread(),
    );
  return notes;
}

function statisticCells(
  statistic: Statistic | null,
  measure: SummaryMeasure,
): WorkbookCell[] {
  if (!statistic) return [countCell(0), blankCell, blankCell, blankCell];
  const numeric = (n: number | null) =>
    n === null
      ? blankCell
      : measure === "rate"
        ? ratioCell(n)
        : decimalCell(n, 1);
  return [
    countCell(statistic.n),
    numeric(statistic.mean),
    numeric(statistic.sd),
    numeric(statistic.se),
  ];
}

function calendarCell(day: CalendarDay, style?: CellStyle): WorkbookCell {
  return dateCell(parseDate(day), style);
}

function fieldCell(value: string): WorkbookCell {
  return value.length > 0 ? textCell(value) : blankCell;
}

function provenance(
  { experiment, model, effectiveVersionId }: ExperimentRecords,
  exportedOn: CalendarDay,
  release: ReleaseStamp | null,
): WorkbookCell[][] {
  const released: [label: string, value: WorkbookCell][] = release
    ? [
        [m.release_label(), textCell(releaseLabel(release))],
        [
          m.release_published_label(),
          textCell(formatUtcTimestamp(release.createdAt)),
        ],
      ]
    : [];
  const fields: [label: string, value: WorkbookCell][] = [
    ...released,
    [m.model_label(), textCell(modelName(model))],
    [
      m.measurement_label(),
      textCell(measurementFormula(experiment.measurement, model.id)),
    ],
    [m.version_label(), textCell(effectiveVersionId ?? m.exp_no_version())],
    [m.experiment_field_plant_material(), fieldCell(experiment.plantMaterial)],
    [m.explant_type_label(), fieldCell(experiment.explantType)],
    [m.base_medium_label(), fieldCell(experiment.baseMedium)],
    [m.inoculated_label(), calendarCell(experiment.inoculatedOn)],
    [
      m.experiment_field_counts_unclear(),
      textCell(
        experiment.countsUnclear
          ? m.workbook_included()
          : m.workbook_excluded(),
      ),
    ],
    [
      m.status_label(),
      textCell(
        experiment.archivedAt
          ? m.workbook_archived_on({
              day: formatDay(experiment.archivedAt.slice(0, 10)),
            })
          : m.exp_active(),
      ),
    ],
    [m.note_label(), fieldCell(experiment.notes)],
    [m.workbook_exported(), calendarCell(exportedOn)],
  ];
  return fields
    .filter(([, value]) => value.kind !== "blank")
    .map(([label, value]) => [textCell(label, { strong: true }), value]);
}
