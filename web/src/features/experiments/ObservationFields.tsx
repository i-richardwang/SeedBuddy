import type { ReactNode } from "react";

import type { CalendarDay } from "../../domain/experiments/schema";
import type { Model } from "../../domain/models/schema";
import { m } from "../../paraglide/messages";
import { Form } from "../../ui/kit/Form";
import { TextArea } from "../../ui/kit/Input";
import { countedClassesLabel } from "../../ui/model-names";
import { CountedClassesField } from "../models/CountedClassesField";
import { DayField } from "./DayField";

export interface ObservationValue {
  observedOn: CalendarDay;

  countedClasses: string[];
  note: string;
}

export function ObservationFields({
  value,
  onChange,
  inoculatedOn,
  taken,
  model,
  disabled,
  collapsibleOptions = false,
  afterDate,
}: {
  value: ObservationValue;
  onChange: (value: ObservationValue) => void;
  inoculatedOn: CalendarDay;
  taken: readonly CalendarDay[];
  model: Model;
  disabled: boolean;
  collapsibleOptions?: boolean;
  afterDate?: ReactNode;
}) {
  const options = (
    <>
      <CountedClassesField
        label={m.observation_counted_classes_label()}
        desc={m.observation_counted_classes_description()}
        disabled={disabled}
        model={model}
        value={value.countedClasses}
        onChange={(countedClasses) => onChange({ ...value, countedClasses })}
      />
      <Form.Field label={m.note_label()}>
        <TextArea
          disabled={disabled}
          value={value.note}
          autoSize={{ minRows: 1, maxRows: 4 }}
          onChange={(event) => onChange({ ...value, note: event.target.value })}
        />
      </Form.Field>
    </>
  );

  return (
    <>
      <DayField
        label={m.observation_date_label()}
        disabled={disabled}
        value={value.observedOn}
        earliest={{
          day: inoculatedOn,
          error: m.observation_before_inoculation(),
        }}
        taken={{ days: taken, error: m.observation_day_taken() }}
        onChange={(observedOn) => onChange({ ...value, observedOn })}
      />
      {afterDate}
      {collapsibleOptions ? (
        <Form.Group
          collapsible
          defaultOpen={false}
          title={
            model.classes.length < 2
              ? m.note_label()
              : m.observation_options_summary({
                  classes: countedClassesLabel(value.countedClasses, model.id),
                })
          }
        >
          {options}
        </Form.Group>
      ) : (
        options
      )}
    </>
  );
}
