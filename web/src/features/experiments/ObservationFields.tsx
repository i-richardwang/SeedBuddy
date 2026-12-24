import type { ReactNode } from "react";

import type { CalendarDay } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Form } from "../../ui/kit/Form";
import { TextArea } from "../../ui/kit/Input";
import { DayField } from "./DayField";

export interface ObservationValue {
  observedOn: CalendarDay;
  note: string;
}

export function ObservationFields({
  value,
  onChange,
  inoculatedOn,
  taken,
  disabled,
  afterDate,
}: {
  value: ObservationValue;
  onChange: (value: ObservationValue) => void;
  inoculatedOn: CalendarDay;
  taken: readonly CalendarDay[];
  disabled: boolean;
  afterDate?: ReactNode;
}) {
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
}
