import { useRouter } from "@tanstack/react-router";
import { ArrowRightLeft } from "lucide-react";
import type { ReactNode } from "react";

import { countsAlike } from "../../domain/experiments/cell-reading";
import type { TreatmentEvidence } from "../../domain/experiments/evidence";
import { rateKind } from "../../domain/experiments/measurement";
import type {
  CompositionChange,
  DesignObservation,
  ExperimentSummary,
  Statistic,
} from "../../domain/experiments/read-model";
import type { Experiment, Treatment } from "../../domain/experiments/schema";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { summaryCell } from "../../domain/experiments/summary";
import { getTreatmentEvidence } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { found } from "../../ui/found";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import { HelpTip } from "../../ui/kit/HelpTip";
import { Icon } from "../../ui/kit/Icon";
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
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { DayClasses } from "./DayClasses";
import { EvidenceDrawer } from "./EvidenceDrawer";
import {
  formatStatistic,
  measureFormula,
  observationLabel,
  rateNote,
  summaryMeasureLabel,
} from "./labels";
import { TreatmentName } from "./TreatmentName";

/** Which statistic to show, and how it is worked out. */
export function SummaryMeasures({
  experiment,
  observations,
  measure,
  onChange,
  extra,
}: {
  experiment: Pick<Experiment, "measurement" | "modelId">;
  observations: readonly DesignObservation[];
  measure: SummaryMeasure;
  onChange: (measure: SummaryMeasure) => void;
  extra?: ReactNode;
}) {
  const { measurement } = experiment;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <ToggleGroup
          aria-label={m.experiment_summary()}
          variant="outlined"
          options={(["rate", "count"] as const).map((value) => ({
            value,
            label: summaryMeasureLabel(value, rateKind(measurement)),
          }))}
          value={measure}
          onChange={onChange}
        />
        <HelpTip
          label={m.summary_notes_label()}
          title={
            <span className="flex max-w-xs flex-col gap-2">
              {measure === "rate" ? (
                <span>{rateNote(measurement.baselineMode)}</span>
              ) : null}
              <span>{m.summary_note_statistics()}</span>
            </span>
          }
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Text as="span" size="xs" type="secondary">
          {measureFormula(measure, experiment, observations)}
        </Text>
        {extra}
      </div>
    </div>
  );
}

/** Every treatment's mean on every day. Each number opens the units it rests on. */
export function SummaryTable({
  source,
  experiment: subject,
  treatments,
  observations,
  summary,
  measure,
}: {
  /** The result the summary belongs to: a release, or null for the experiment as it reads now. */
  source: { experiment: string; release: string | null; fingerprint: string };
  experiment: Pick<Experiment, "measurement" | "modelId">;
  treatments: readonly Treatment[];
  observations: readonly DesignObservation[];
  summary: ExperimentSummary;
  measure: SummaryMeasure;
}) {
  const router = useRouter();
  const evidence = useLoadedDialog<{ evidence: TreatmentEvidence }>();
  const { experiment, release, fingerprint } = source;
  const show = (treatment: string, observation: string) =>
    evidence.show(
      "evidence",
      async () =>
        found(
          await getTreatmentEvidence({
            data: { experiment, release, treatment, observation },
          }),
        ),
      m.evidence_not_loaded(),
    );
  const shown = evidence.last?.value;
  const label = summaryMeasureLabel(measure, summary.rateKind);
  return (
    <>
      <Table aria-label={m.experiment_summary()} size="small">
        <TableHeader>
          <tr>
            <TableHead fixed="start" rowSpan={2} className="min-w-36">
              {m.treatment_label()}
            </TableHead>
            {observations.map((observation) => (
              <TableHead key={observation.id} colSpan={2} className="border-s">
                {observationLabel(observation)}
                <DayClasses
                  observation={observation}
                  observations={observations}
                  experiment={subject}
                />
              </TableHead>
            ))}
          </tr>
          <tr>
            {observations.map((observation) => (
              <MeasureHeads key={observation.id} label={label} />
            ))}
          </tr>
        </TableHeader>
        <TableBody>
          {treatments.map((treatment) => (
            <TableRow key={treatment.id}>
              <TableCell fixed="start" cellSlot="title">
                <TreatmentName treatment={treatment} />
              </TableCell>
              {observations.map((observation) => {
                const cell = summaryCell(summary, treatment.id, observation.id);
                return (
                  <SummaryCells
                    key={observation.id}
                    statistic={cell?.[measure] ?? null}
                    change={cell?.compositionChange[measure] ?? null}
                    observation={observation}
                    observations={observations}
                    measure={measure}
                    subject={m.evidence_open({
                      treatment: treatment.name,
                      day: observationLabel(observation),
                    })}
                    onOpen={() => show(treatment.id, observation.id)}
                  />
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {shown ? (
        <EvidenceDrawer
          evidence={shown}
          measure={measure}
          onRefresh={
            shown.fingerprint === fingerprint
              ? undefined
              : () => {
                  void router.invalidate();
                  show(shown.treatment.id, shown.observation.id);
                }
          }
          open={evidence.open}
          onClose={evidence.close}
        />
      ) : null}
    </>
  );
}

function MeasureHeads({ label }: { label: string }) {
  return (
    <>
      <TableHead numeric className="min-w-28 border-s">
        {label}
      </TableHead>
      <TableHead numeric className="w-14">
        {m.summary_column_n()}
      </TableHead>
    </>
  );
}

function SummaryCells({
  statistic,
  change,
  observation,
  observations,
  measure,
  subject,
  onOpen,
}: {
  statistic: Statistic | null;
  change: CompositionChange | null;
  observation: DesignObservation;
  observations: readonly DesignObservation[];
  measure: SummaryMeasure;
  /** What pressing the number shows. */
  subject: string;
  onOpen: () => void;
}) {
  return (
    <>
      <TableCell numeric className="border-s whitespace-nowrap">
        <TextLink render={<button type="button" onClick={onOpen} />}>
          {statistic ? formatStatistic(statistic, measure) : <Absent />}
          <span className="sr-only"> {subject}</span>
        </TextLink>
      </TableCell>
      <TableCell numeric className="whitespace-nowrap">
        {statistic ? (
          <Text
            as="span"
            type="tertiary"
            className="inline-flex items-center justify-end gap-1"
          >
            {change ? (
              <CompositionMark
                change={change}
                observation={observation}
                observations={observations}
              />
            ) : null}
            {formatCount(statistic.n)}
          </Text>
        ) : (
          <Absent />
        )}
      </TableCell>
    </>
  );
}

/** Says that the mean rests on other units than it did before, which can move it by itself. */
function CompositionMark({
  change: { previousObservation, left, joined },
  observation,
  observations,
}: {
  change: CompositionChange;
  observation: DesignObservation;
  observations: readonly DesignObservation[];
}) {
  const before = observations.find((day) => day.id === previousObservation);
  if (!before || !countsAlike(before, observation)) return null;
  const note = m.composition_changed({
    day: observationLabel(before),
    left: formatCount(left),
    joined: formatCount(joined),
  });
  return (
    <Tooltip title={note}>
      <span className="inline-flex items-center">
        <Icon icon={ArrowRightLeft} size={12} aria-label={note} />
      </span>
    </Tooltip>
  );
}
