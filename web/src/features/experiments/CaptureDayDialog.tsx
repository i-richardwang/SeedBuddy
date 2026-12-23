import { useState } from "react";

import type { ObservationFrame } from "../../domain/experiments/read-model";
import { type Experiment, today } from "../../domain/experiments/schema";
import { createObservation } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Text } from "../../ui/kit/Text";
import { DayField } from "./DayField";

const FORM_ID = "capture-day";

interface CaptureDayDialogProps {
  experiment: Experiment;
  observations: readonly ObservationFrame[];
  open: boolean;
  onClose: () => void;
}

/** Asks for one date: the observation of that day is photographed, recorded first if there is none. */
export function CaptureDayDialog(props: CaptureDayDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => <CaptureDaySession {...props} afterClose={afterClose} />}
    </DialogSession>
  );
}

function CaptureDaySession({
  experiment: { id: experiment, inoculatedOn, measurement },
  observations,
  open,
  onClose,
  afterClose,
}: CaptureDayDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const navigateAfterWrite = useNavigateAfterWrite();
  const [day, setDay] = useState(() => {
    const now = today();
    return now < inoculatedOn ? inoculatedOn : now;
  });
  const recorded = observations.find((item) => item.observedOn === day);
  const first = observations[0];

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.capture_title()}
      okText={m.capture_start()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(
            async () =>
              recorded ??
              (await createObservation({
                data: { experiment, observedOn: day, note: "", images: [] },
              })),
            m.observation_not_recorded(),
            {
              invalidate: false,
              onSuccess: async (observation) => {
                onClose();
                await navigateAfterWrite({
                  to: "/experiments/$experiment/capture",
                  params: { experiment },
                  search: { observation: observation.id },
                });
              },
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <DayField
          label={m.observation_date_label()}
          disabled={action.busy}
          value={day}
          earliest={{
            day: inoculatedOn,
            error: m.observation_before_inoculation(),
          }}
          onChange={setDay}
        />
        {recorded ? (
          <Text type="secondary">
            {m.capture_day_recorded({ count: recorded.photographed })}
          </Text>
        ) : measurement.baselineMode === "measured_day" &&
          first &&
          day < first.observedOn ? (
          <Alert type="warning" title={m.observation_new_baseline()} />
        ) : (
          <Text type="secondary">{m.capture_day_new()}</Text>
        )}
      </Form>
    </FormDialog>
  );
}
