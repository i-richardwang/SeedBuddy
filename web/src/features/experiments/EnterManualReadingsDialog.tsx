import { useState } from "react";

import { businessFailureSchema } from "../../domain/errors";
import { overtakenReadingsDetailsSchema } from "../../domain/experiments/errors";
import { requiredManualClasses } from "../../domain/experiments/measurement";
import type { ManualEntryRow } from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  ManualReading,
  ObservationRef,
  Treatment,
} from "../../domain/experiments/schema";
import {
  getManualEntry,
  updateManualReadings,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { found } from "../../ui/found";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { InputNumber } from "../../ui/kit/Input";
import { Select } from "../../ui/kit/Select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { formatList } from "../../ui/lists";
import { classLabel, countedClassesLabel } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { observationLabel } from "./labels";
import {
  type ManualReadingDraft,
  manualReadingDraft,
  manualReadingDrafts,
  manualReadingEntries,
  reloadedDrafts,
} from "./manual-readings";
import { TreatmentName } from "./TreatmentName";

const FORM_ID = "enter-manual-readings";

export interface ManualEntry {
  treatment: string;
  rows: ManualEntryRow[];
}

export async function readManualEntry(
  ref: ObservationRef,
  treatment: string,
): Promise<ManualEntry> {
  const rows = await getManualEntry({ data: { ...ref, treatment } });
  return { treatment, rows: found(rows) };
}

export function EnterManualReadingsDialog(props: {
  experiment: Experiment;
  observation: ExperimentObservation;
  treatments: readonly Treatment[];
  entry: ManualEntry;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <ManualReadingsSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function ManualReadingsSession({
  experiment,
  observation,
  treatments,
  entry,
  open,
  onClose,
  afterClose,
}: {
  experiment: Experiment;
  observation: ExperimentObservation;
  treatments: readonly Treatment[];
  entry: ManualEntry;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const singleUnit = treatments.length === 1 && entry.rows.length === 1;
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.manual_readings_title({
        observation: observationLabel(observation),
      })}
      okText={m.manual_readings_save()}
      formId={FORM_ID}
      busy={action.busy}
      width={singleUnit ? undefined : "wide"}
    >
      <ManualReadingsForm
        experiment={experiment}
        observation={observation}
        treatments={treatments}
        entry={entry}
        singleUnit={singleUnit}
        action={action}
        onDone={onClose}
      />
    </FormDialog>
  );
}

function ManualReadingsForm({
  experiment: { id: experiment, modelId, measurement },
  observation,
  treatments,
  entry,
  singleUnit,
  action,
  onDone,
}: {
  experiment: Experiment;
  observation: ExperimentObservation;
  treatments: readonly Treatment[];
  entry: ManualEntry;
  singleUnit: boolean;
  action: AsyncAction;
  onDone: () => void;
}) {
  const classes = requiredManualClasses(measurement, observation);
  // The photograph's reading sums these, which are fewer than the classes entered on some days.
  const photographedClasses = countedClassesLabel(
    measurement.numeratorClasses,
    modelId,
  );
  const loading = useAsyncAction();
  const [shown, setShown] = useState(entry.treatment);
  const [read, setRead] = useState<ReadonlyMap<string, ManualEntryRow[]>>(
    () => new Map([[entry.treatment, entry.rows]]),
  );
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ManualReadingDraft>>(
    () => manualReadingDrafts(classes, entry.rows),
  );
  const [incomplete, setIncomplete] = useState<readonly string[]>([]);
  const [overtaken, setOvertaken] = useState(false);
  const rows = read.get(shown) ?? [];
  const everyRow = [...read.values()].flat();
  const existing = new Map(
    everyRow.flatMap((row): [string, ManualReading][] =>
      row.manual ? [[row.unit.id, row.manual]] : [],
    ),
  );
  const codeOf = new Map(everyRow.map((row) => [row.unit.id, row.unit.code]));
  const incompleteSet = new Set(incomplete);
  const show = (treatment: string) => {
    if (read.has(treatment)) {
      setShown(treatment);
      return;
    }
    void loading.run(
      () =>
        readManualEntry({ experiment, observation: observation.id }, treatment),
      m.experiment_units_not_loaded(),
      {
        invalidate: false,
        onSuccess: ({ rows }) => {
          setRead((previous) => new Map(previous).set(treatment, rows));
          setDrafts(
            (previous) =>
              new Map([...manualReadingDrafts(classes, rows), ...previous]),
          );
          setShown(treatment);
        },
      },
    );
  };
  /** Reads the same units again, keeping the drafts nobody else has touched. */
  const reload = () =>
    loading.run(
      () =>
        Promise.all(
          [...read].map(async ([treatment, before]) => {
            const { rows } = await readManualEntry(
              { experiment, observation: observation.id },
              treatment,
            );
            const units = new Set(before.map(({ unit }) => unit.id));
            return {
              treatment,
              before,
              after: rows.filter(({ unit }) => units.has(unit.id)),
            };
          }),
        ),
      m.experiment_units_not_loaded(),
      {
        invalidate: false,
        onSuccess: (latest) => {
          setRead(
            new Map(latest.map(({ treatment, after }) => [treatment, after])),
          );
          setDrafts((previous) =>
            latest.reduce(
              (drafts, { before, after }) =>
                reloadedDrafts(classes, drafts, before, after),
              new Map(previous),
            ),
          );
          setOvertaken(false);
          action.clearError();
        },
      },
    );
  const setValue = (unit: string, name: string, value: number | null) => {
    setDrafts((previous) => {
      const next = new Map(previous);
      next.set(unit, { ...previous.get(unit), [name]: value });
      return next;
    });
    setIncomplete((previous) => previous.filter((item) => item !== unit));
  };

  const sole = singleUnit ? rows[0] : undefined;
  const soleDraft = sole ? (drafts.get(sole.unit.id) ?? {}) : undefined;
  const soleHasDraft = soleDraft
    ? classes.some((name) => soleDraft[name] != null)
    : false;

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        const checked = manualReadingEntries(classes, drafts, existing);
        setIncomplete(checked.incomplete);
        if (checked.incomplete.length > 0) return;
        if (checked.entries.length === 0) {
          onDone();
          return;
        }
        void action
          .run(
            () =>
              updateManualReadings({
                data: {
                  experiment,
                  observation: observation.id,
                  readings: checked.entries,
                },
              }),
            m.manual_readings_not_saved(),
            {
              onSuccess: onDone,
            },
          )
          .then((result) =>
            setOvertaken(!result.ok && wasOvertaken(result.error)),
          );
      }}
    >
      <Text as="p" size="xs" type="secondary">
        {m.manual_readings_description()}
      </Text>
      {action.error ? (
        <Alert
          type="error"
          {...action.error}
          action={
            overtaken ? (
              <Button
                size="small"
                loading={loading.busy}
                onClick={() => void reload()}
              >
                {m.manual_readings_load_latest()}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {incomplete.length > 0 ? (
        <Alert
          type="error"
          title={m.manual_readings_incomplete({
            units: formatList(
              incomplete.map((unit) => codeOf.get(unit) ?? unit),
            ),
          })}
        />
      ) : null}
      {sole && soleDraft ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <div className="flex items-center gap-2">
              <Text as="span" weight="medium">
                {sole.unit.code}
              </Text>
              {sole.photographed ? (
                <Text
                  as="span"
                  size="xs"
                  type="tertiary"
                  className="tabular-nums"
                >
                  {m.manual_readings_from_photo({
                    classes: photographedClasses,
                    count: formatCount(sole.photographed.count),
                  })}
                </Text>
              ) : null}
            </div>
            {soleHasDraft ? (
              <Button
                type="text"
                size="small"
                disabled={action.busy}
                onClick={() => {
                  const unit = sole.unit.id;
                  setDrafts((previous) =>
                    new Map(previous).set(
                      unit,
                      manualReadingDraft(classes, null),
                    ),
                  );
                  setIncomplete((previous) =>
                    previous.filter((id) => id !== unit),
                  );
                }}
              >
                {m.unit_manual_clear()}
              </Button>
            ) : null}
          </div>
          {classes.map((name) => (
            <Form.Field
              key={name}
              layout="horizontal"
              label={classLabel(name, modelId)}
            >
              <InputNumber
                aria-invalid={
                  incompleteSet.has(sole.unit.id) && soleDraft[name] == null
                    ? true
                    : undefined
                }
                aria-label={m.manual_readings_field({
                  unit: sole.unit.code,
                  class: classLabel(name, modelId),
                })}
                className="w-28"
                min={0}
                step={1}
                disabled={action.busy}
                value={soleDraft[name] ?? null}
                onChange={(value) => setValue(sole.unit.id, name, value)}
              />
            </Form.Field>
          ))}
        </div>
      ) : (
        <Table
          aria-label={m.manual_readings_label()}
          size="small"
          toolbar={
            treatments.length > 1 ? (
              <Select
                aria-label={m.treatment_label()}
                className="max-w-52"
                popupWidth="content"
                size="small"
                disabled={action.busy || loading.busy}
                options={treatments.map((item) => ({
                  value: item.id,
                  label: <TreatmentName treatment={item} />,
                }))}
                value={shown}
                onChange={show}
              />
            ) : undefined
          }
        >
          <TableHeader>
            <tr>
              <TableHead fixed="start" className="min-w-24 whitespace-nowrap">
                {m.experiment_column_unit()}
              </TableHead>
              {classes.map((name) => (
                <TableHead key={name} className="min-w-28">
                  {classLabel(name, modelId)}
                </TableHead>
              ))}
              <TableHead className="min-w-24" numeric>
                {m.manual_readings_column_photograph({
                  classes: photographedClasses,
                })}
              </TableHead>
            </tr>
          </TableHeader>
          <TableBody>
            {rows.map(({ unit, photographed }) => {
              const draft = drafts.get(unit.id) ?? {};
              const hasIssue = incompleteSet.has(unit.id);
              return (
                <TableRow key={unit.id}>
                  <TableCell
                    fixed="start"
                    cellSlot="title"
                    className="whitespace-nowrap"
                  >
                    <Text
                      as="span"
                      type={hasIssue ? "error" : undefined}
                      weight={hasIssue ? "medium" : undefined}
                    >
                      {unit.code}
                    </Text>
                  </TableCell>
                  {classes.map((name) => (
                    <TableCell key={name}>
                      <InputNumber
                        aria-invalid={
                          hasIssue && draft[name] == null ? true : undefined
                        }
                        aria-label={m.manual_readings_field({
                          unit: unit.code,
                          class: classLabel(name, modelId),
                        })}
                        className="w-24"
                        size="small"
                        min={0}
                        step={1}
                        disabled={action.busy}
                        value={draft[name] ?? null}
                        onChange={(value) => setValue(unit.id, name, value)}
                      />
                    </TableCell>
                  ))}
                  <TableCell numeric>
                    <Text as="span" type="tertiary" className="tabular-nums">
                      {photographed ? (
                        formatCount(photographed.count)
                      ) : (
                        <Absent />
                      )}
                    </Text>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Form>
  );
}

/** Whether someone else changed one of the counts while they were being entered. */
function wasOvertaken(error: unknown): boolean {
  const failure = businessFailureSchema.safeParse(error);
  return (
    failure.success &&
    overtakenReadingsDetailsSchema.safeParse(failure.data.details).success
  );
}
