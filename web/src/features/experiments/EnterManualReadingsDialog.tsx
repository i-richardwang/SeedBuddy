import { Eraser, Undo2 } from "lucide-react";
import { useState } from "react";

import { requiredManualClasses } from "../../domain/experiments/measurement";
import type { ManualEntryRow } from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  ObservationRef,
  Treatment,
} from "../../domain/experiments/schema";
import {
  getManualEntry,
  updateManualReadings,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { isOvertaken } from "../../ui/errors";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { found } from "../../ui/found";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { ActionIcon } from "../../ui/kit/ActionIcon";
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
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { formatList } from "../../ui/lists";
import { classLabel, countedClassesLabel } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { observationLabel } from "./labels";
import {
  canWithdraw,
  type ManualReadingDraft,
  manualReadingEntries,
  overtakenRows,
  reloadedDrafts,
  setWithdrawn,
  shownNumber,
  typeNumber,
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
    () => new Map(),
  );
  const [incomplete, setIncomplete] = useState<readonly string[]>([]);
  const [overtaken, setOvertaken] = useState(false);
  const rows = read.get(shown) ?? [];
  const everyRow = [...read.values()].flat();
  const changed = overtakenRows(drafts, everyRow).map(({ unit }) => unit);
  const changedSet = new Set(changed.map(({ id }) => id));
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
          // A unit moved here since the other treatments were read is no longer theirs.
          const units = new Set(rows.map(({ unit }) => unit.id));
          setRead((previous) =>
            new Map(
              [...previous].map(([other, listed]) => [
                other,
                listed.filter(({ unit }) => !units.has(unit.id)),
              ]),
            ).set(treatment, rows),
          );
          setShown(treatment);
        },
      },
    );
  };
  /** Reads the counts again, keeping the drafts on those nobody else has changed. */
  const reload = () =>
    loading.run(
      () =>
        Promise.all(
          [...read.keys()].map((treatment) =>
            readManualEntry(
              { experiment, observation: observation.id },
              treatment,
            ),
          ),
        ),
      m.experiment_units_not_loaded(),
      {
        invalidate: false,
        onSuccess: (entries) => {
          const latest = entries.map(({ treatment, rows }) => ({
            treatment,
            rows: singleUnit
              ? rows.filter(({ unit }) => unit.id === entry.rows[0]!.unit.id)
              : rows,
          }));
          setRead(
            new Map(latest.map(({ treatment, rows }) => [treatment, rows])),
          );
          setDrafts((previous) =>
            reloadedDrafts(
              previous,
              latest.flatMap(({ rows }) => rows),
            ),
          );
          setOvertaken(false);
          action.clearError();
        },
      },
    );
  const settle = (unit: string) =>
    setIncomplete((previous) => previous.filter((item) => item !== unit));
  const withdraw = (row: ManualEntryRow, withdrawn: boolean) => {
    setDrafts((previous) => setWithdrawn(previous, row, withdrawn));
    settle(row.unit.id);
  };
  const numberInput = (
    row: ManualEntryRow,
    name: string,
    look: { className: string; size?: "small" },
  ) => {
    const { unit } = row;
    const value = shownNumber(drafts, row, name);
    return (
      <InputNumber
        {...look}
        aria-invalid={
          incompleteSet.has(unit.id) && value === null ? true : undefined
        }
        aria-label={m.manual_readings_field({
          unit: unit.code,
          class: classLabel(name, modelId),
        })}
        min={0}
        step={1}
        disabled={action.busy || drafts.get(unit.id)?.withdrawn}
        value={value}
        onChange={(next) => {
          setDrafts((previous) => typeNumber(previous, row, name, next));
          settle(unit.id);
        }}
      />
    );
  };

  const loadLatest = (
    <Button size="small" loading={loading.busy} onClick={() => void reload()}>
      {m.manual_readings_load_latest()}
    </Button>
  );
  const sole = singleUnit ? rows[0] : undefined;
  const soleWithdrawn = sole && drafts.get(sole.unit.id)?.withdrawn;

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        const checked = manualReadingEntries(classes, drafts);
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
            setOvertaken(!result.ok && isOvertaken(result.error)),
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
          action={overtaken ? loadLatest : undefined}
        />
      ) : null}
      {changed.length > 0 && !overtaken ? (
        <Alert
          type="warning"
          title={m.manual_readings_changed({
            units: formatList(changed.map(({ code }) => code)),
          })}
          description={m.manual_readings_changed_description()}
          action={loadLatest}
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
      {sole ? (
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
              {soleWithdrawn ? <WithdrawnTag /> : null}
            </div>
            {canWithdraw(drafts, sole) ? (
              <Button
                type="text"
                size="small"
                icon={soleWithdrawn ? Undo2 : Eraser}
                disabled={action.busy}
                onClick={() => withdraw(sole, !soleWithdrawn)}
              >
                {soleWithdrawn ? m.unit_manual_keep() : m.unit_manual_clear()}
              </Button>
            ) : null}
          </div>
          {classes.map((name) => (
            <Form.Field
              key={name}
              layout="horizontal"
              label={classLabel(name, modelId)}
            >
              {numberInput(sole, name, { className: "w-28" })}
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
              <TableHead className="w-12">
                <span className="sr-only">{m.column_actions()}</span>
              </TableHead>
            </tr>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const { unit, photographed } = row;
              const withdrawn = drafts.get(unit.id)?.withdrawn ?? false;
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
                    {withdrawn ? <WithdrawnTag /> : null}
                    {changedSet.has(unit.id) ? (
                      <Tag color="error" size="small" className="ms-2">
                        {m.manual_readings_changed_tag()}
                      </Tag>
                    ) : null}
                  </TableCell>
                  {classes.map((name) => (
                    <TableCell key={name}>
                      {numberInput(row, name, {
                        className: "w-24",
                        size: "small",
                      })}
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
                  <TableCell>
                    {canWithdraw(drafts, row) ? (
                      <ActionIcon
                        icon={withdrawn ? Undo2 : Eraser}
                        size="small"
                        disabled={action.busy}
                        title={
                          withdrawn
                            ? m.manual_readings_keep({ unit: unit.code })
                            : m.manual_readings_clear({ unit: unit.code })
                        }
                        onClick={() => withdraw(row, !withdrawn)}
                      />
                    ) : null}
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

function WithdrawnTag() {
  return (
    <Tag color="warning" size="small" className="ms-2">
      {m.manual_readings_clearing()}
    </Tag>
  );
}
