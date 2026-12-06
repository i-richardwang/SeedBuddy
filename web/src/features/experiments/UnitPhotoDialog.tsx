import { updateObservationImages } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { LoadInboxPicker } from "../photos/InboxPicker";
import { ImageDropZone } from "../upload/ImageDropZone";
import { storedOnHand } from "../upload/photos-on-hand";
import { usePhotosOnHand } from "../upload/usePhotosOnHand";

const FORM_ID = "unit-photo";

interface UnitPhotoDialogProps {
  experiment: string;
  observation: string;
  unit: string;
  filename?: string;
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
  filename,
  open,
  onClose,
  afterClose,
}: UnitPhotoDialogProps & { afterClose: () => void }) {
  const onHand = usePhotosOnHand();
  const action = useAsyncAction({ report: "inline" });
  const [photo] = storedOnHand(onHand.photos);
  const assignment = photo
    ? { unit, digest: photo.digest, filename: photo.filename }
    : undefined;
  const failureTitle = filename
    ? m.unit_image_not_replaced()
    : m.observation_photos_not_matched();

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={
        filename
          ? m.unit_replace_heading({ file: filename })
          : m.unit_add_photo()
      }
      okText={
        onHand.storing
          ? m.observation_photos_uploading()
          : filename
            ? m.unit_replace()
            : m.unit_add_photo()
      }
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={onHand.storing || assignment === undefined}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          if (!assignment) return;
          void action.run(
            () =>
              updateObservationImages({
                data: {
                  experiment,
                  observation,
                  images: [assignment],
                },
              }),
            failureTitle,
            {
              onSuccess: onClose,
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <div className="flex justify-end empty:hidden">
          <LoadInboxPicker
            onHand={onHand}
            disabled={action.busy || onHand.photos.length > 0}
            multiple={false}
          />
        </div>
        <ImageDropZone
          photos={onHand.photos}
          onUpload={onHand.upload}
          onRemove={onHand.remove}
          onRetry={onHand.retry}
          disabled={action.busy}
          multiple={false}
        />
      </Form>
    </FormDialog>
  );
}
