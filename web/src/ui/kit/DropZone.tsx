import { X } from "lucide-react";
import {
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";

import { m } from "../../paraglide/messages";
import { ActionIcon } from "./ActionIcon";
import { Button } from "./Button";
import { Icon, type IconProps } from "./Icon";
import { Progress } from "./Progress";

// Elements that own their click; the input is included so its synthetic click is not re-dispatched.
const INTERACTIVE = "button, a, input, [role='button']";

interface DropZoneProps {
  /** Passed to <input accept>; drag-and-drop files are not filtered. */
  accept: string;
  children?: ReactNode;
  description: ReactNode;
  disabled?: boolean;
  icon: IconProps["icon"];
  /** Enables multi-select in the file chooser; drops always pass all dropped files. */
  multiple: boolean;
  onFiles: (files: File[]) => void;
  selectText: string;
  title: ReactNode;
}

export function DropZone({
  accept,
  children,
  description,
  disabled = false,
  icon,
  multiple,
  onFiles,
  selectText,
  title,
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  // Track nested dragenter/dragleave depth to prevent flicker over child elements.
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const titleId = useId();

  const take = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    onFiles(Array.from(list));
  };
  const holdsFiles = (event: DragEvent) =>
    Array.from(event.dataTransfer.types).includes("Files");
  // The button stays the keyboard target; pointer clicks anywhere else on the area open the chooser too.
  const chooseFromArea = (event: MouseEvent<HTMLElement>) => {
    if (disabled) return;
    const owner =
      event.target instanceof Element
        ? event.target.closest(INTERACTIVE)
        : null;
    if (owner && event.currentTarget.contains(owner)) return;
    inputRef.current?.click();
  };

  return (
    <div className="ui-drop-zone">
      <section
        aria-labelledby={titleId}
        className="ui-drop-zone-area"
        data-disabled={disabled ? "" : undefined}
        data-dragging={dragging ? "" : undefined}
        onClick={chooseFromArea}
        onDragEnter={(event) => {
          if (disabled || !holdsFiles(event)) return;
          event.preventDefault();
          depth.current += 1;
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (disabled || !holdsFiles(event)) return;
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDragging(false);
        }}
        onDragOver={(event) => {
          if (disabled || !holdsFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(event) => {
          if (disabled) return;
          event.preventDefault();
          depth.current = 0;
          setDragging(false);
          take(event.dataTransfer.files);
        }}
      >
        <span aria-hidden className="ui-drop-zone-icon">
          <Icon icon={icon} size={24} strokeWidth={1.5} />
        </span>
        <div className="ui-drop-zone-text">
          <div className="ui-drop-zone-title" id={titleId}>
            {title}
          </div>
          <div className="ui-drop-zone-description">{description}</div>
        </div>
        <Button
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          size="small"
        >
          {selectText}
        </Button>
        <input
          accept={accept}
          aria-label={selectText}
          className="ui-drop-zone-input"
          disabled={disabled}
          multiple={multiple}
          onChange={(event) => {
            take(event.currentTarget.files);
            // Reset value so re-selecting the same file still fires onChange.
            event.currentTarget.value = "";
          }}
          ref={inputRef}
          tabIndex={-1}
          type="file"
        />
      </section>
      {children}
    </div>
  );
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return m.ui_file_size_bytes({ bytes });
  if (bytes < 1024 ** 2) return m.ui_file_size_kib({ kibibytes: bytes / 1024 });
  return m.ui_file_size_mib({ mebibytes: bytes / 1024 ** 2 });
}

export function DropZoneFileList({ children }: { children: ReactNode }) {
  return <ul className="ui-drop-zone-file-list">{children}</ul>;
}

export type DropZoneFileStatus = "uploading" | "done" | "error";

interface DropZoneFileProps {
  actions?: ReactNode;
  name: string;
  onRemove?: () => void;
  /** Normalized 0..1 progress; rendered only while status is "uploading". */
  progress?: number;
  /** Size in bytes. */
  size: number;
  status?: DropZoneFileStatus;
  statusText?: ReactNode;
}

function extension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : "";
}

export function DropZoneFile({
  actions,
  name,
  onRemove,
  progress,
  size,
  status,
  statusText,
}: DropZoneFileProps) {
  return (
    <li className="ui-drop-zone-file" data-status={status}>
      <span aria-hidden className="ui-drop-zone-file-icon">
        {extension(name).slice(0, 4)}
      </span>
      <div className="ui-drop-zone-file-info">
        <div className="ui-drop-zone-file-name" title={name}>
          {name}
        </div>
        <div className="ui-drop-zone-file-meta">
          <span>{fileSize(size)}</span>
          {statusText != null && (
            <span className="ui-drop-zone-file-status">{statusText}</span>
          )}
        </div>
        {status === "uploading" && progress !== undefined && (
          <Progress
            aria-label={m.ui_drop_zone_progress({ file: name })}
            className="ui-drop-zone-file-progress"
            max={1}
            value={progress}
          />
        )}
      </div>
      {(actions || onRemove) && (
        <div className="ui-drop-zone-file-actions">
          {actions}
          {onRemove && (
            <ActionIcon
              aria-label={m.ui_drop_zone_remove({ file: name })}
              icon={X}
              onClick={onRemove}
              size="small"
            />
          )}
        </div>
      )}
    </li>
  );
}
