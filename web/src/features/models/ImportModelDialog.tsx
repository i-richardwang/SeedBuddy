import { FileArchive } from "lucide-react";
import { useState } from "react";

import type { Model } from "../../domain/models/schema";
import { m } from "../../paraglide/messages";
import { errorMessage } from "../../ui/errors";
import { FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { DropZone } from "../../ui/kit/DropZone";
import { importModelBundle } from "./import-bundle";

const stages = {
  reading: m.version_import_reading,
  uploading: m.version_import_uploading,
  registering: m.version_import_registering,
};
export function ImportModelDialog({
  model,
  onClose,
}: {
  model: Pick<Model, "id" | "classes">;
  onClose: () => void;
}) {
  const action = useAsyncAction();
  const [stage, setStage] = useState<keyof typeof stages>("reading");
  const [failure, setFailure] = useState<string | null>(null);
  const upload = async (files: File[]) => {
    setFailure(null);
    const result = await action.run(
      () => importModelBundle(model, files, setStage),
      m.version_import_failed(),
      { onSuccess: onClose },
    );
    if (!result.ok) setFailure(errorMessage(result.error));
  };
  return (
    <FormDialog
      open
      busy={action.busy}
      onClose={onClose}
      title={m.version_import_action()}
    >
      {failure && (
        <Alert
          type="error"
          title={m.version_import_failed()}
          description={failure}
        />
      )}
      {action.busy ? (
        <Alert type="info" title={stages[stage]()} />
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
    </FormDialog>
  );
}
