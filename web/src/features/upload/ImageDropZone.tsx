import { ImageUp, RotateCw, X } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  MAX_IMAGE_BYTES,
  MAX_UPLOADED_IMAGE_PIXELS,
  SOURCE_IMAGE_EXTENSIONS,
  sourceImageFileError,
} from "../../domain/images/canonical";
import { isBatchRecord } from "../../domain/photos/batch";
import { m } from "../../paraglide/messages";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Alert } from "../../ui/kit/Alert";
import {
  DropZone,
  DropZoneFile,
  DropZoneFileList,
  type DropZoneFileStatus,
} from "../../ui/kit/DropZone";
import { formatList } from "../../ui/lists";
import { formatPercent } from "../../ui/numbers";
import { imageFileErrorLabel } from "./labels";
import type { PhotoOnHand } from "./photos-on-hand";

const FILE_STATUS = {
  storing: "uploading",
  stored: "done",
  failed: "error",
} as const satisfies Record<PhotoOnHand["state"]["status"], DropZoneFileStatus>;

function storingStatusText(progress: number): string {
  if (progress <= 0) return m.upload_preparing();
  if (progress >= 1) return m.upload_saving();
  return formatPercent(progress);
}

/**
 * The drop area for photo files. Its `children` sit under the area, typically the `PhotosOnHandList`;
 * a single-photo zone replaces whatever `photos` holds.
 */
export function ImageDropZone({
  photos,
  onUpload,
  onRemove,
  disabled,
  multiple = true,
  batchRecords = false,
  children,
}: {
  photos: readonly PhotoOnHand[];
  onUpload: (files: File[]) => void;
  onRemove: (id: number) => void;
  disabled: boolean;
  multiple?: boolean;
  /** Also passes on the record seedbuddy keeps of a sorted batch. */
  batchRecords?: boolean;
  children?: ReactNode;
}) {
  const [rejectedNotice, setRejectedNotice] = useState<{
    title: string;
    description: string;
  } | null>(null);

  const addFiles = (incoming: File[]) => {
    const rejected = incoming.flatMap((file) => {
      if (batchRecords && isBatchRecord(file.name)) return [];
      const error = sourceImageFileError(file);
      return error ? [{ file, error }] : [];
    });
    const accepted = incoming.filter(
      (file) => !rejected.some((item) => item.file === file),
    );
    if (rejected.length > 0) {
      setRejectedNotice({
        title: m.photos_not_added({
          files: formatList(rejected.map(({ file }) => file.name)),
        }),
        description: formatList([
          ...new Set(rejected.map(({ error }) => imageFileErrorLabel(error))),
        ]),
      });
    } else if (accepted.length > 0) {
      setRejectedNotice(null);
    }
    if (accepted.length === 0) return;
    if (multiple) {
      onUpload(accepted);
      return;
    }
    for (const photo of photos) onRemove(photo.id);
    onUpload(accepted.slice(0, 1));
  };

  return (
    <DropZone
      accept={[
        ...SOURCE_IMAGE_EXTENSIONS,
        ...(batchRecords ? [".json"] : []),
      ].join(",")}
      disabled={disabled}
      icon={ImageUp}
      multiple={multiple}
      title={m.dropzone_label()}
      description={
        <>
          {m.dropzone_limits({
            megabytes: MAX_IMAGE_BYTES / (1024 * 1024),
            megapixels: MAX_UPLOADED_IMAGE_PIXELS / 1_000_000,
          })}
          {batchRecords ? (
            <span className="block">{m.dropzone_batch_hint()}</span>
          ) : null}
        </>
      }
      selectText={m.dropzone_select()}
      onFiles={addFiles}
    >
      {rejectedNotice ? (
        <Alert
          type="warning"
          title={rejectedNotice.title}
          description={rejectedNotice.description}
          action={
            <ActionIcon
              aria-label={m.ui_close()}
              icon={X}
              size="small"
              onClick={() => setRejectedNotice(null)}
            />
          }
        />
      ) : null}
      {children}
    </DropZone>
  );
}

/** The photos a form holds, whether uploaded or taken from the inbox, each with its progress and controls. */
export function PhotosOnHandList({
  photos,
  onRemove,
  onRetry,
  disabled,
  annotate,
}: {
  photos: readonly PhotoOnHand[];
  onRemove: (id: number) => void;
  onRetry: (id: number) => void;
  disabled: boolean;
  annotate?: (photo: PhotoOnHand) => ReactNode;
}) {
  if (photos.length === 0) return null;
  return (
    <DropZoneFileList>
      {photos.map((photo) => {
        const { id, filename, bytes, state } = photo;
        const canRetry = state.status === "failed" && !disabled;
        const extraActions = annotate?.(photo);
        return (
          <DropZoneFile
            key={id}
            name={filename}
            size={bytes}
            status={FILE_STATUS[state.status]}
            progress={state.status === "storing" ? state.progress : undefined}
            statusText={
              state.status === "stored"
                ? m.dropzone_ready()
                : state.status === "failed"
                  ? state.reason
                  : storingStatusText(state.progress)
            }
            actions={
              extraActions || canRetry ? (
                <>
                  {extraActions}
                  {canRetry ? (
                    <ActionIcon
                      aria-label={m.dropzone_retry({ file: filename })}
                      icon={RotateCw}
                      size="small"
                      title={m.retry_action()}
                      onClick={() => onRetry(id)}
                    />
                  ) : null}
                </>
              ) : undefined
            }
            onRemove={disabled ? undefined : () => onRemove(id)}
          />
        );
      })}
    </DropZoneFileList>
  );
}
