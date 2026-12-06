import { FileArchive, LoaderCircle } from "lucide-react";
import { useState } from "react";

import { m } from "../../paraglide/messages";
import type { AsyncAction } from "../../ui/hooks/useAsyncAction";
import { DropZone } from "../../ui/kit/DropZone";
import { Icon } from "../../ui/kit/Icon";
import { Progress } from "../../ui/kit/Progress";
import { Text } from "../../ui/kit/Text";
import { type ImportProgress, importCorpusArchive } from "./import-archive";

export function ImportArchiveForm({
  model,
  name,
  action: { run },
  onDone,
}: {
  model: string;
  name: string;
  action: AsyncAction;
  onDone: () => void;
}) {
  const [progress, setProgress] = useState<ImportProgress | null>(null);

  const importArchive = (file: File) =>
    void run(
      () => importCorpusArchive(file, model, setProgress),
      m.corpus_not_imported(),
      {
        onSuccess: onDone,
      },
    ).then((result) => {
      if (!result.ok) {
        setProgress(null);
      }
    });

  return progress ? (
    <ImportProgressPanel name={name} progress={progress} />
  ) : (
    <DropZone
      accept=".zip,application/zip"
      multiple={false}
      icon={FileArchive}
      title={m.corpus_import_drop_label()}
      description={m.corpus_import_drop_description()}
      selectText={m.corpus_import_select()}
      onFiles={([file]) => {
        if (file) importArchive(file);
      }}
    />
  );
}

function ImportProgressPanel({
  name,
  progress,
}: {
  name: string;
  progress: ImportProgress;
}) {
  const total =
    progress.phase === "reading" ? 0 : progress.manifest.images.length;
  return (
    <div
      aria-live="polite"
      className="flex min-h-40 flex-col justify-center gap-3"
    >
      <Text size="base" className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <Text as="span" type="tertiary" className="flex">
            <Icon icon={LoaderCircle} size={14} spin />
          </Text>
          {progress.phase === "reading" ? (
            m.corpus_import_reading()
          ) : (
            <span className="truncate">
              {m.corpus_import_storing({
                scope: progress.manifest.tag ?? name,
              })}
            </span>
          )}
        </span>
        {progress.phase === "reading" ? null : (
          <Text as="span" type="secondary" className="shrink-0 tabular-nums">
            {m.corpus_import_storing_count({ stored: progress.stored, total })}
          </Text>
        )}
      </Text>
      <Progress
        aria-label={m.corpus_import_progress()}
        value={progress.phase === "reading" ? 0 : progress.stored}
        max={Math.max(total, 1)}
      />
    </div>
  );
}
