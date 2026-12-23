import { useState } from "react";

import {
  CULTURE_EVENT_REFUSALS,
  CULTURE_EVENT_TYPES,
  type CultureEventsResult,
  type CultureEventType,
} from "../../domain/experiments/culture-events";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { createCultureEvents } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { toast } from "../../ui/kit/Toast";
import { formatList } from "../../ui/lists";
import {
  cultureEventLabel,
  cultureEventRefusalLabel,
  observationLabel,
} from "./labels";
import {
  choiceSelection,
  choiceSize,
  type UnitChoice,
  unlessChanged,
} from "./unit-choice";

const descriptions = {
  contaminated: m.culture_desc_contaminated,
  discarded: m.culture_desc_discarded,
  missing: m.culture_desc_missing,
  nonviable: m.culture_desc_nonviable,
  harvested: m.culture_desc_harvested,
} satisfies Record<CultureEventType, () => string>;

const FORM_ID = "record-culture-event";

export function RecordCultureEventDialog(props: {
  experiment: string;
  choice: UnitChoice<{ id: string }>;
  defaultObservationId?: string;
  observations: ExperimentObservation[];
  open: boolean;
  onClose: () => void;
  onDone: (type: CultureEventType) => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <RecordCultureEventSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function RecordCultureEventSession({
  experiment,
  choice,
  defaultObservationId,
  observations,
  open,
  onClose,
  onDone,
  afterClose,
}: {
  experiment: string;
  choice: UnitChoice<{ id: string }>;
  defaultObservationId?: string;
  observations: ExperimentObservation[];
  open: boolean;
  onClose: () => void;
  onDone: (type: CultureEventType) => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const count = choiceSize(choice);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        count === 1
          ? m.culture_event_record()
          : m.culture_event_record_units({ count })
      }
      okText={m.culture_event_record_action()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <CultureEventForm
        experiment={experiment}
        choice={choice}
        defaultObservationId={defaultObservationId}
        observations={observations}
        action={action}
        onDone={onDone}
      />
    </FormDialog>
  );
}

// Callers only open this dialog when at least one observation exists.
function CultureEventForm({
  experiment,
  choice,
  defaultObservationId,
  observations,
  action,
  onDone,
}: {
  experiment: string;
  choice: UnitChoice<{ id: string }>;
  defaultObservationId?: string;
  observations: ExperimentObservation[];
  action: AsyncAction;
  onDone: (type: CultureEventType) => void;
}) {
  const [type, setType] = useState<CultureEventType>("contaminated");
  const [observation, setObservation] = useState(
    defaultObservationId ?? observations.at(-1)!.id,
  );

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(
          () =>
            unlessChanged(
              createCultureEvents({
                data: {
                  experiment,
                  units: choiceSelection(choice),
                  type,
                  observation,
                },
              }),
            ),
          m.culture_event_not_recorded(),
          {
            onSuccess: (result) => {
              if (result === "changed") {
                toast.error({
                  title: m.culture_event_not_recorded(),
                  description: m.culture_event_units_changed(),
                });
              } else if (!("units" in choice) || choice.units.length > 1) {
                reportRecorded(result);
              }
              onDone(type);
            },
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <Form.Field label={m.status_label()} hint={descriptions[type]()}>
        <Select
          disabled={action.busy}
          options={CULTURE_EVENT_TYPES.map((value) => ({
            label: cultureEventLabel(value),
            value,
          }))}
          value={type}
          onChange={setType}
        />
      </Form.Field>
      <Form.Field label={m.observation_label()}>
        <Select
          disabled={action.busy}
          options={observations.map((item) => ({
            label: observationLabel(item),
            value: item.id,
          }))}
          value={observation}
          onChange={setObservation}
        />
      </Form.Field>
    </Form>
  );
}

function reportRecorded({ recorded, passedOver }: CultureEventsResult) {
  const title = m.culture_event_recorded_count({ count: recorded.length });
  if (passedOver.length === 0) {
    toast.success(title);
    return;
  }
  toast.success({
    title,
    description: CULTURE_EVENT_REFUSALS.map((reason) => {
      const codes = passedOver
        .filter((unit) => unit.reason === reason)
        .map((unit) => unit.code);
      return codes.length === 0 ? null : (
        <span key={reason} className="block">
          {m.culture_event_passed_over({
            reason: cultureEventRefusalLabel(reason),
            units: formatList(codes),
          })}
        </span>
      );
    }),
  });
}
