import { useState } from "react";

import type { ArchiveGaps } from "../../domain/experiments/read-model";
import type { ResultRelease } from "../../domain/experiments/releases";
import { createExperimentRelease } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Input, TextArea } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";
import { ArchiveGapsNote, hasGaps } from "./ArchiveGapsNote";

const FORM_ID = "publish-release";

interface PublishReleaseDialogProps {
  experiment: string;
  /** Photographs without a finished reading, read just before the dialog opens. */
  gaps: ArchiveGaps;
  open: boolean;
  onClose: () => void;
  onPublished: (release: ResultRelease) => void;
}

export function PublishReleaseDialog(props: PublishReleaseDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <PublishReleaseSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function PublishReleaseSession({
  experiment,
  gaps,
  open,
  onClose,
  onPublished,
  afterClose,
}: PublishReleaseDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const unfinished = hasGaps(gaps);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.release_publish()}
      okText={unfinished ? m.release_publish_anyway() : m.release_publish()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(
            () =>
              createExperimentRelease({ data: { experiment, label, note } }),
            m.release_not_published(),
            {
              onSuccess: (release) => {
                onPublished(release);
                onClose();
              },
            },
          );
        }}
      >
        <Text as="p" size="xs" type="secondary">
          {m.release_description()}
        </Text>
        {unfinished ? (
          <Alert
            type="warning"
            title={m.release_gaps_title()}
            description={
              <ArchiveGapsNote
                gaps={gaps}
                description={m.release_gaps_description()}
              />
            }
          />
        ) : null}
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <Form.Field
          name="label"
          label={m.release_field_label()}
          required
          validate={(value) =>
            String(value ?? "").trim() === ""
              ? m.release_field_label_required()
              : null
          }
        >
          <Input
            disabled={action.busy}
            maxLength={120}
            placeholder={m.release_field_label_placeholder()}
            value={label}
            onValueChange={setLabel}
          />
        </Form.Field>
        <Form.Field name="note" label={m.note_label()}>
          <TextArea
            autoSize={{ minRows: 2, maxRows: 6 }}
            disabled={action.busy}
            maxLength={2000}
            value={note}
            onChange={(event) => setNote(event.currentTarget.value)}
          />
        </Form.Field>
      </Form>
    </FormDialog>
  );
}
