import { useState } from "react";

import type { ExperimentObservation } from "../../domain/experiments/schema";
import {
  getPhotoSlots,
  updateObservationImages,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { isOvertaken } from "../../ui/errors";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { found } from "../../ui/found";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { observationLabel } from "./labels";
import {
  ObservationPhotosField,
  type PhotoPlacing,
  useObservationPhotos,
} from "./observation-photos";

const FORM_ID = "add-photos";

interface AddPhotosDialogProps {
  experiment: string;
  observation: ExperimentObservation;
  placing: PhotoPlacing;
  open: boolean;
  onClose: () => void;
}

export function AddPhotosDialog(props: AddPhotosDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => <AddPhotosSession {...props} afterClose={afterClose} />}
    </DialogSession>
  );
}

function AddPhotosSession({
  experiment,
  observation,
  placing,
  open,
  onClose,
  afterClose,
}: AddPhotosDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const photos = useObservationPhotos({
    experiment,
    placing,
    day: observation.observedOn,
  });
  const loading = useAsyncAction();
  const [overtaken, setOvertaken] = useState(false);
  const canSubmit =
    !action.busy && !loading.busy && !photos.pending && photos.ready.length > 0;
  const reload = () =>
    loading.run(
      async () =>
        found(
          await getPhotoSlots({
            data: { experiment, observation: observation.id },
          }),
        ),
      m.experiment_units_not_loaded(),
      {
        invalidate: false,
        onSuccess: (slots) => {
          photos.reload(slots);
          setOvertaken(false);
          action.clearError();
        },
      },
    );

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.observation_photos_heading({
        observation: observationLabel(observation),
      })}
      okText={
        photos.onHand.storing
          ? m.observation_photos_uploading()
          : m.observation_photos_match_count({ count: photos.ready.length })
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
          void action
            .run(
              () =>
                updateObservationImages({
                  data: {
                    experiment,
                    observation: observation.id,
                    images: photos.ready,
                  },
                }),
              m.observation_photos_not_matched(),
              {
                onSuccess: onClose,
              },
            )
            .then((result) =>
              setOvertaken(!result.ok && isOvertaken(result.error)),
            );
        }}
      >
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
                  {m.unit_photo_load_latest()}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        <ObservationPhotosField
          allowPartial
          photos={photos}
          day={observation.observedOn}
          disabled={action.busy || loading.busy}
        />
      </Form>
    </FormDialog>
  );
}
