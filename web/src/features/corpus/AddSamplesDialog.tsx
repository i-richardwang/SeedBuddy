import { useState } from "react";

import type { AddSamples, ModelTag } from "../../domain/corpus/schema";
import { addModelSamples } from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { DialogSession } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { Modal } from "../../ui/kit/Modal";
import { Select } from "../../ui/kit/Select";
import { Tabs } from "../../ui/kit/Tabs";
import { toast } from "../../ui/kit/Toast";
import { LoadInboxPicker } from "../photos/InboxPicker";
import { ImageDropZone } from "../upload/ImageDropZone";
import { usePhotosOnHand } from "../upload/usePhotosOnHand";
import { ImportArchiveForm } from "./ImportArchiveForm";

interface AddSamplesDialogProps {
  model: string;
  tags: ModelTag[];
  images?: AddSamples["images"];
  experiments?: { id: string; name: string }[];
  open: boolean;
  onClose: () => void;
  name?: string;
}
export function AddSamplesDialog(props: AddSamplesDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => <AddSamplesSession {...props} afterClose={afterClose} />}
    </DialogSession>
  );
}
function AddSamplesSession({
  model,
  tags,
  images,
  experiments,
  open,
  onClose,
  name: modelLabel,
  afterClose,
}: AddSamplesDialogProps & { afterClose: () => void }) {
  const [tag, setTag] = useState("");
  const [name, setName] = useState("");
  const [experiment, setExperiment] = useState(experiments?.[0]?.id ?? "");
  const [sourceTab, setSourceTab] = useState<
    "upload" | "experiment" | "archive"
  >("upload");
  const photos = usePhotosOnHand();
  const action = useAsyncAction();
  const source =
    images ??
    (sourceTab === "experiment"
      ? { experiment }
      : photos.photos.flatMap((p) =>
          p.state.status === "stored"
            ? [{ digest: p.state.digest, filename: p.filename }]
            : [],
        ));
  const ready =
    (Array.isArray(source) ? source.length > 0 : !!source.experiment) &&
    (sourceTab !== "upload" || (!photos.storing && !photos.failed)) &&
    (tag !== "new" || !!name.trim());
  return (
    <Modal
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={images ? m.corpus_add_menu() : m.corpus_add_samples()}
      busy={action.busy}
      {...(sourceTab === "archive"
        ? {
            footer: (
              <Button disabled={action.busy} onClick={onClose}>
                {m.ui_close()}
              </Button>
            ),
          }
        : {
            formId: "add-samples",
            okText: m.add_action(),
            okDisabled: !ready,
          })}
    >
      {!images && (
        <Tabs
          aria-label={m.corpus_sample_source()}
          activeKey={sourceTab}
          onChange={setSourceTab}
          items={[
            {
              key: "upload",
              label: m.corpus_upload(),
              disabled: action.busy,
            },
            {
              key: "experiment",
              label: m.corpus_from_experiment(),
              disabled: action.busy || !experiments?.length,
            },
            {
              key: "archive",
              label: m.corpus_import_heading(),
              disabled: action.busy,
            },
          ]}
        />
      )}
      {sourceTab === "archive" ? (
        <ImportArchiveForm
          model={model}
          name={modelLabel ?? model}
          action={action}
          onDone={onClose}
        />
      ) : (
        <Form
          id="add-samples"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(
              () =>
                addModelSamples({
                  data: {
                    model,
                    images: source,
                    tags: tag && tag !== "new" ? [tag] : [],
                    newTag: tag === "new" ? name : undefined,
                  },
                }),
              m.corpus_add_nothing_added(),
              {
                onSuccess: (result) => {
                  onClose();
                  toast.success(
                    result.added > 0
                      ? m.corpus_added_toast({ added: result.added })
                      : m.corpus_already_present_toast(),
                  );
                },
              },
            );
          }}
        >
          {open && !images && sourceTab === "upload" && (
            <LoadInboxPicker onHand={photos} disabled={action.busy} />
          )}
          {!images && sourceTab === "upload" && (
            <ImageDropZone
              photos={photos.photos}
              onUpload={photos.upload}
              onRemove={photos.remove}
              onRetry={photos.retry}
              disabled={action.busy}
            />
          )}
          {sourceTab === "experiment" && experiments && (
            <Form.Field
              label={m.experiment_column_experiment()}
              desc={m.corpus_experiment_eligible()}
            >
              <Select
                value={experiment}
                onChange={setExperiment}
                options={experiments.map((e) => ({
                  value: e.id,
                  label: e.name,
                }))}
              />
            </Form.Field>
          )}
          <Form.Field label={m.corpus_tags()}>
            <Select
              value={tag}
              onChange={setTag}
              options={[
                { value: "", label: m.corpus_no_tag() },
                ...tags.map((t) => ({ value: t.id, label: t.name })),
                { value: "new", label: m.corpus_new_tag() },
              ]}
            />
          </Form.Field>
          {tag === "new" && (
            <Form.Field label={m.corpus_new_tag()}>
              <Input maxLength={80} value={name} onValueChange={setName} />
            </Form.Field>
          )}
        </Form>
      )}
    </Modal>
  );
}
