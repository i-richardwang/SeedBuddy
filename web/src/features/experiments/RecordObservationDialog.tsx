import { parseDate } from "@internationalized/date";
import { useState } from "react";

import {
  type CalendarDay,
  type ExperimentObservation,
  today,
} from "../../domain/experiments/schema";
import type { Model } from "../../domain/models/schema";
import { createObservation } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { ObservationFields, type ObservationValue } from "./ObservationFields";
import {
  ObservationPhotosField,
  type PhotoPlacing,
  useObservationPhotos,
} from "./observation-photos";

const FORM_ID = "observation";

export function unusedObservationDate(
  inoculatedOn: CalendarDay,
  observations: readonly ExperimentObservation[],
  now: CalendarDay,
) {
  let day = parseDate(now < inoculatedOn ? inoculatedOn : now);
  const taken = new Set(observations.map((item) => item.observedOn));
  // CalendarDate saturates at its last representable day. Wrap to inoculation
  // and bound the search by the number of occupied dates.
  for (let checked = 0; checked <= taken.size; checked++) {
    if (!taken.has(day.toString())) return day.toString();
    const next = day.add({ days: 1 });
    day = next.compare(day) > 0 ? next : parseDate(inoculatedOn);
  }
  return null;
}

export function RecordObservationDialog(props: {
  experiment: string;
  inoculatedOn: CalendarDay;
  model: Model;
  observations: readonly ExperimentObservation[];
  placing: PhotoPlacing;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <RecordObservationSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function RecordObservationSession({
  experiment,
  inoculatedOn,
  model,
  observations,
  placing,
  open,
  onClose,
  afterClose,
}: Parameters<typeof RecordObservationDialog>[0] & {
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const previous = observations.at(-1);
  const [initialDay] = useState(() =>
    unusedObservationDate(inoculatedOn, observations, today()),
  );
  const [value, setValue] = useState<ObservationValue>(() => ({
    observedOn: initialDay ?? inoculatedOn,
    countedClasses: previous?.countedClasses ?? model.countedClasses,
    note: "",
  }));
  const photos = useObservationPhotos({
    experiment,
    placing,
    day: value.observedOn,
  });
  const canSubmit =
    initialDay !== null &&
    !action.busy &&
    !photos.pending &&
    photos.unmatched === 0;

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.observation_record()}
      okText={
        photos.onHand.storing
          ? m.observation_photos_uploading()
          : photos.ready.length > 0
            ? m.observation_record_count({ count: photos.ready.length })
            : m.observation_record()
      }
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={!canSubmit}
      width="wide"
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          void action.run(
            () =>
              createObservation({
                data: { experiment, ...value, images: photos.ready },
              }),
            m.observation_not_recorded(),
            {
              onSuccess: onClose,
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <ObservationFields
          collapsibleOptions
          value={value}
          onChange={setValue}
          inoculatedOn={inoculatedOn}
          taken={observations.map((observation) => observation.observedOn)}
          model={model}
          disabled={action.busy}
          afterDate={
            <>
              {observations[0] &&
                value.observedOn < observations[0].observedOn && (
                  <Alert type="warning" title={m.observation_new_baseline()} />
                )}
              {initialDay === null && (
                <Alert
                  type="warning"
                  title={m.observation_no_available_date()}
                />
              )}
              <ObservationPhotosField photos={photos} disabled={action.busy} />
            </>
          }
        />
      </Form>
    </FormDialog>
  );
}
