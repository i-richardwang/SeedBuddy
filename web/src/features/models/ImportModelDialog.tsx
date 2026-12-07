import { FileArchive, LoaderCircle } from "lucide-react";
import { useState } from "react";

import type { Model } from "../../domain/models/schema";
import { m } from "../../paraglide/messages";
import { DialogSession } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { DropZone } from "../../ui/kit/DropZone";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Modal } from "../../ui/kit/Modal";
import { Progress } from "../../ui/kit/Progress";
import { Text } from "../../ui/kit/Text";
import { importModelBundle } from "./import-bundle";

const STAGES = {
  reading: { label: m.version_import_reading, step: 1 },
  uploading: { label: m.version_import_uploading, step: 2 },
  registering: { label: m.version_import_registering, step: 3 },
} as const;

interface ImportModelDialogProps {
  model: Pick<Model, "id" | "classes">;
  open: boolean;
  onClose: () => void;
}

export function ImportModelDialog(props: ImportModelDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <ImportModelSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function ImportModelSession({
  model,
  open,
  onClose,
  afterClose,
}: ImportModelDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const [stage, setStage] = useState<keyof typeof STAGES>("reading");
  const upload = (files: File[]) => {
    setStage("reading");
    void action.run(
      () => importModelBundle(model, files, setStage),
      m.version_import_failed(),
      { onSuccess: onClose },
    );
  };
  const current = STAGES[stage];
  return (
    <Modal
      open={open}
      busy={action.busy}
      onClose={onClose}
      afterClose={afterClose}
      title={m.version_import_action()}
      footer={
        <Button disabled={action.busy} onClick={onClose}>
          {m.ui_close()}
        </Button>
      }
    >
      <Flexbox gap={12}>
        {action.error ? <Alert type="error" {...action.error} /> : null}
        {action.busy ? (
          <div
            aria-live="polite"
            className="flex min-h-36 flex-col justify-center gap-3"
          >
            <Text size="base" className="flex items-center gap-2">
              <Text as="span" type="tertiary" className="flex">
                <Icon icon={LoaderCircle} size={14} spin />
              </Text>
              <span>{current.label()}</span>
            </Text>
            <Progress
              aria-label={m.version_import_action()}
              value={current.step}
              max={3}
            />
          </div>
        ) : (
          <DropZone
            multiple
            accept=".zip,.json,.pt"
            icon={FileArchive}
            title={m.version_import_bundle()}
            selectText={m.version_import_select()}
            description={m.version_import_files()}
            onFiles={upload}
          />
        )}
      </Flexbox>
    </Modal>
  );
}
