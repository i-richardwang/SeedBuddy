import { useEffect, useState } from "react";

import type {
  ExperimentFrame,
  ObservationFrame,
} from "../../domain/experiments/read-model";
import type { InboxPhoto } from "../../domain/photos/read-model";
import { getExperimentPage } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { errorMessage } from "../../ui/errors";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { found } from "../../ui/found";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useDialog } from "../../ui/hooks/useDialog";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { AddPhotosDialog } from "./AddPhotosDialog";
import { observationLabel } from "./labels";
import { type PhotoPlacing, readPhotoPlacing } from "./observation-photos";
import { RecordObservationDialog } from "./RecordObservationDialog";

const FORM_ID = "place-photos";

const NEW_DAY = "new";

interface PlacePhotosDialogProps {
  experiments: readonly { id: string; name: string }[];
  photos: readonly InboxPhoto[];
  open: boolean;
  onClose: () => void;
}

interface Place {
  frame: ExperimentFrame;
  /** Null records a new observation. */
  observation: ObservationFrame | null;
  placing: PhotoPlacing;
}

/** Asks which observation the photos belong to, then opens the dialog that fills it with them on hand. */
export function PlacePhotosDialog(props: PlacePhotosDialogProps) {
  const filling = useDialog<{ place: Place }>();
  return (
    <>
      <DialogSession open={props.open}>
        {(afterClose) => (
          <ChoosePlaceSession
            {...props}
            afterClose={afterClose}
            onChosen={(place) => {
              props.onClose();
              filling.show("place", place);
            }}
          />
        )}
      </DialogSession>
      {filling.last ? (
        <FillPlaceDialog
          place={filling.last.value}
          open={filling.open}
          onClose={filling.close}
        />
      ) : null}
    </>
  );
}

function FillPlaceDialog({
  place: { frame, observation, placing },
  open,
  onClose,
}: {
  place: Place;
  open: boolean;
  onClose: () => void;
}) {
  const { experiment, model, observations } = frame;
  return observation ? (
    <AddPhotosDialog
      experiment={experiment.id}
      observation={observation}
      placing={placing}
      open={open}
      onClose={onClose}
    />
  ) : (
    <RecordObservationDialog
      experiment={experiment.id}
      inoculatedOn={experiment.inoculatedOn}
      model={model}
      observations={observations}
      placing={placing}
      open={open}
      onClose={onClose}
    />
  );
}

function ChoosePlaceSession({
  experiments,
  photos,
  open,
  onClose,
  afterClose,
  onChosen,
}: PlacePhotosDialogProps & {
  afterClose: () => void;
  onChosen: (place: Place) => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [experiment, setExperiment] = useState(experiments[0]?.id ?? "");
  const [day, setDay] = useState(NEW_DAY);
  const { frame, error, retry } = useExperimentFrame(experiment);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.place_photos_heading({ count: photos.length })}
      okText={m.place_photos_choose_units()}
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={!frame}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          if (!frame || action.busy) return;
          const observation =
            frame.observations.find((item) => item.id === day) ?? null;
          void action.run(
            () =>
              readPhotoPlacing({ experiment, observation: observation?.id }),
            m.experiment_units_not_loaded(),
            {
              invalidate: false,
              onSuccess: (placing) => {
                const digests = new Set(photos.map((photo) => photo.digest));
                onChosen({
                  frame,
                  observation,
                  placing: {
                    ...placing,
                    picked: placing.inbox.filter((photo) =>
                      digests.has(photo.digest),
                    ),
                  },
                });
              },
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <Form.Field label={m.experiment_column_experiment()} required>
          <Select
            disabled={action.busy}
            options={experiments.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            value={experiment}
            onChange={(next) => {
              setExperiment(next);
              setDay(NEW_DAY);
            }}
          />
        </Form.Field>
        {error ? (
          <Alert
            type="error"
            title={m.observation_not_loaded()}
            detail={error}
            action={
              <Button size="small" onClick={retry}>
                {m.retry_action()}
              </Button>
            }
          />
        ) : (
          <Form.Field label={m.observation_date_label()} required>
            <Select
              disabled={!frame || action.busy}
              options={[
                { value: NEW_DAY, label: m.place_photos_new_day() },
                ...(frame?.observations ?? [])
                  .map((item) => ({
                    value: item.id,
                    label: observationLabel(item),
                    disabled: item.available === 0,
                  }))
                  .reverse(),
              ]}
              value={day}
              onChange={setDay}
            />
          </Form.Field>
        )}
      </Form>
    </FormDialog>
  );
}

async function readFrame(experiment: string): Promise<ExperimentFrame> {
  const page = await getExperimentPage({
    data: { experiment, view: { tab: "treatments" } },
  });
  return found(page && "frame" in page ? page.frame : null);
}

/** The chosen experiment's observations; answers for one chosen earlier are dropped. */
function useExperimentFrame(experiment: string) {
  const [answer, setAnswer] = useState<{
    frame?: ExperimentFrame;
    error?: string;
  }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setAnswer({});
    readFrame(experiment).then(
      (frame) => {
        if (active) setAnswer({ frame });
      },
      (cause) => {
        if (active) setAnswer({ error: errorMessage(cause) });
      },
    );
    return () => {
      active = false;
    };
  }, [experiment, attempt]);
  return { ...answer, retry: () => setAttempt((count) => count + 1) };
}
