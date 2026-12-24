import { useState } from "react";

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
import { previewSrc } from "../../ui/viewport/picture";
import { PhotoSourceTabs } from "../photos/PhotoSourceTabs";
import { storedOnHand } from "../upload/photos-on-hand";
import { usePhotosOnHand } from "../upload/usePhotosOnHand";

const FORM_ID = "unit-photo";

interface UnitPhotoDialogProps {
  experiment: string;
  observation: string;
  unit: string;
  /** The photograph the unit holds that day, which the new one replaces. */
  photo: { digest: string; filename: string } | null;
  open: boolean;
  onClose: () => void;
}

export function UnitPhotoDialog(props: UnitPhotoDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => <UnitPhotoSession {...props} afterClose={afterClose} />}
    </DialogSession>
  );
}

function UnitPhotoSession({
  experiment,
  observation,
  unit,
  photo,
  open,
  onClose,
  afterClose,
}: UnitPhotoDialogProps & { afterClose: () => void }) {
  const onHand = usePhotosOnHand();
  const action = useAsyncAction({ report: "inline" });
  const loading = useAsyncAction();
  // The page behind may move on to someone else's photo; only the one named here is replaced.
  const [held, setHeld] = useState<{
    digest: string | null;
    filename?: string;
  }>(photo ?? { digest: null });
  const [state, setState] = useState<"seen" | "overtaken" | "reloaded">("seen");
  const [chosen] = storedOnHand(onHand.photos);
  const assignment = chosen && {
    unit,
    digest: chosen.digest,
    filename: chosen.filename,
    replaces: held.digest,
  };
  const replacing = held.digest !== null;
  const busy = action.busy || loading.busy;
  const reload = () =>
    loading.run(
      async () => {
        const slots = found(
          await getPhotoSlots({ data: { experiment, observation } }),
        );
        return found(slots.find((slot) => slot.id === unit) ?? null);
      },
      m.experiment_units_not_loaded(),
      {
        invalidate: false,
        onSuccess: (slot) => {
          setHeld({ digest: slot.photo });
          setState("reloaded");
          action.clearError();
        },
      },
    );

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        held.filename
          ? m.unit_replace_heading({ file: held.filename })
          : replacing
            ? m.unit_replace_latest()
            : m.unit_add_photo()
      }
      okText={
        onHand.storing
          ? m.observation_photos_uploading()
          : replacing
            ? m.unit_replace()
            : m.unit_add_photo()
      }
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={onHand.storing || loading.busy || assignment === undefined}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          if (!assignment || busy) return;
          void action
            .run(
              () =>
                updateObservationImages({
                  data: {
                    experiment,
                    observation,
                    images: [assignment],
                  },
                }),
              replacing
                ? m.unit_image_not_replaced()
                : m.observation_photos_not_matched(),
              {
                onSuccess: onClose,
              },
            )
            .then((result) => {
              if (!result.ok && isOvertaken(result.error))
                setState("overtaken");
            });
        }}
      >
        {action.error ? (
          <Alert
            type="error"
            {...action.error}
            action={
              state === "overtaken" ? (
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
        {state === "reloaded" ? (
          <Alert
            type="warning"
            title={replacing ? m.unit_photo_now() : m.unit_photo_removed()}
            description={
              held.digest ? (
                <img
                  alt=""
                  className="mt-2 aspect-square w-36 object-cover"
                  decoding="async"
                  src={previewSrc(held.digest)}
                />
              ) : undefined
            }
          />
        ) : null}
        <PhotoSourceTabs
          label={m.photo_source()}
          onHand={onHand}
          multiple={false}
          disabled={busy}
        />
      </Form>
    </FormDialog>
  );
}
