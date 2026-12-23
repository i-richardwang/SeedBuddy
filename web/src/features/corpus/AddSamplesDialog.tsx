import { useState } from "react";

import type { AddSamples, ModelTag } from "../../domain/corpus/schema";
import { addModelSamples } from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { DialogSession } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { Modal } from "../../ui/kit/Modal";
import { Select } from "../../ui/kit/Select";
import { toast } from "../../ui/kit/Toast";
import { type PhotoSource, PhotoSourceTabs } from "../photos/PhotoSourceTabs";
import { storedOnHand } from "../upload/photos-on-hand";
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
    PhotoSource | "experiment" | "archive"
  >("upload");
  const photos = usePhotosOnHand();
  const action = useAsyncAction();
  // Uploads and inbox picks share the photos on hand, so either tab adds both.
  const fromPhotos =
    !images && sourceTab !== "experiment" && sourceTab !== "archive";
  const source =
    images ??
    (sourceTab === "experiment"
      ? { experiment }
      : storedOnHand(photos.photos).map(({ digest, filename }) => ({
          digest,
          filename,
        })));
  const ready =
    (Array.isArray(source) ? source.length > 0 : !!source.experiment) &&
    (!fromPhotos || (!photos.storing && !photos.failed)) &&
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
      <Flexbox gap={16}>
        {!images && (
          <PhotoSourceTabs<"experiment" | "archive">
            label={m.corpus_sample_source()}
            onHand={photos}
            multiple
            disabled={action.busy}
            tab={sourceTab}
            onTabChange={setSourceTab}
            extraTabs={[
              {
                key: "experiment",
                label: m.corpus_from_experiment(),
                disabled: !experiments?.length,
                content: experiments ? (
                  <Form.Field
                    label={m.experiment_column_experiment()}
                    desc={m.corpus_experiment_eligible()}
                  >
                    <Select
                      value={experiment}
                      disabled={action.busy}
                      onChange={setExperiment}
                      options={experiments.map((e) => ({
                        value: e.id,
                        label: e.name,
                      }))}
                    />
                  </Form.Field>
                ) : null,
              },
              {
                key: "archive",
                label: m.corpus_import_heading(),
                content: (
                  <ImportArchiveForm
                    model={model}
                    name={modelLabel ?? model}
                    action={action}
                    onDone={onClose}
                  />
                ),
              },
            ]}
          />
        )}
        {sourceTab === "archive" ? null : (
          <Form
            id="add-samples"
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready || action.busy) return;
              void action.run(
                () =>
                  addModelSamples({
                    data: {
                      model,
                      images: source,
                      tagIds: tag && tag !== "new" ? [tag] : [],
                      tagName: tag === "new" ? name : undefined,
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
            <Form.Field label={m.corpus_tags()}>
              <Select
                value={tag}
                disabled={action.busy}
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
                <Input
                  maxLength={80}
                  disabled={action.busy}
                  value={name}
                  onValueChange={setName}
                />
              </Form.Field>
            )}
          </Form>
        )}
      </Flexbox>
    </Modal>
  );
}
