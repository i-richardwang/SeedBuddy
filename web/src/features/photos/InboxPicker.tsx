import { useEffect, useState } from "react";

import type { InboxPhoto } from "../../domain/photos/read-model";
import { getInboxPhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { errorMessage } from "../../ui/errors";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Checkbox } from "../../ui/kit/Checkbox";
import { Flexbox } from "../../ui/kit/Flex";
import { Input } from "../../ui/kit/Input";
import { Modal } from "../../ui/kit/Modal";
import { PreviewThumb } from "../../ui/kit/PreviewLayout";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { Timestamp } from "../../ui/Timestamp";
import { previewSrc } from "../../ui/viewport/picture";
import type { PhotosOnHandView } from "../upload/usePhotosOnHand";

export function InboxPicker({
  inbox,
  onHand,
  disabled,
  multiple = true,
}: {
  inbox: InboxPhoto[];
  onHand: PhotosOnHandView;
  disabled: boolean;
  multiple?: boolean;
}) {
  const held = new Set(
    onHand.photos.flatMap((p) =>
      p.state.status === "stored" ? [p.state.digest] : [],
    ),
  );
  const waiting = inbox.filter((p) => !held.has(p.digest));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  if (!waiting.length) return null;
  const shown = waiting.filter((photo) =>
    photo.filename.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const selected = waiting.filter((photo) => checked.has(photo.digest));
  const take = (photos: InboxPhoto[]) => {
    onHand.take(photos);
    setOpen(false);
  };
  return (
    <>
      <Flexbox horizontal align="center" gap={8}>
        <Button
          size="small"
          disabled={disabled}
          onClick={() => {
            setQuery("");
            setChecked(new Set());
            setOpen(true);
          }}
        >
          {m.inbox_choose()}
        </Button>
        <Tag size="small">{waiting.length}</Tag>
      </Flexbox>
      <Modal
        width="wide"
        open={open}
        onClose={() => setOpen(false)}
        title={m.inbox_choose_count({ count: waiting.length })}
        {...(multiple
          ? {
              okText: m.inbox_take_all({ count: selected.length }),
              okDisabled: !selected.length || disabled,
              onOk: () => take(selected),
            }
          : { footer: null })}
      >
        <Flexbox gap={12}>
          <Input
            type="search"
            aria-label={m.inbox_search()}
            placeholder={m.inbox_search()}
            value={query}
            onValueChange={setQuery}
          />
          {multiple && (
            <Flexbox horizontal gap={8}>
              <Button
                size="small"
                disabled={!shown.length}
                onClick={() =>
                  setChecked(
                    new Set([
                      ...checked,
                      ...shown.map((photo) => photo.digest),
                    ]),
                  )
                }
              >
                {m.ui_table_select_all()}
              </Button>
              <Button
                size="small"
                disabled={!checked.size}
                onClick={() => setChecked(new Set())}
              >
                {m.experiment_selection_clear()}
              </Button>
            </Flexbox>
          )}
          <Flexbox gap={8} className="max-h-96 overflow-y-auto">
            {!shown.length && (
              <Text type="secondary">{m.inbox_no_matches()}</Text>
            )}
            {shown.map((photo) =>
              multiple ? (
                <Checkbox
                  key={photo.digest}
                  checked={checked.has(photo.digest)}
                  onChange={(on) => {
                    const next = new Set(checked);
                    if (on) next.add(photo.digest);
                    else next.delete(photo.digest);
                    setChecked(next);
                  }}
                >
                  <InboxPhotoLabel photo={photo} />
                </Checkbox>
              ) : (
                <Button
                  key={photo.digest}
                  type="text"
                  className="h-auto w-full justify-start py-1.5"
                  onClick={() => take([photo])}
                >
                  <InboxPhotoLabel photo={photo} />
                </Button>
              ),
            )}
          </Flexbox>
        </Flexbox>
      </Modal>
    </>
  );
}

function InboxPhotoLabel({ photo }: { photo: InboxPhoto }) {
  return (
    <Flexbox horizontal align="center" gap={10} className="min-w-0 flex-1">
      <PreviewThumb src={previewSrc(photo.digest)} alt="" />
      <Flexbox gap={2} className="min-w-0 flex-1">
        <Text ellipsis>{photo.filename}</Text>
        <Text size="xs" type="secondary">
          <Timestamp value={photo.addedAt} />
        </Text>
      </Flexbox>
    </Flexbox>
  );
}

export function LoadInboxPicker({
  onHand,
  disabled,
  multiple = true,
}: {
  onHand: PhotosOnHandView;
  disabled: boolean;
  multiple?: boolean;
}) {
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "loaded"; inbox: InboxPhoto[] }
    | { status: "error"; detail: string }
  >({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    getInboxPhotos().then(
      (rows) => {
        if (active) {
          setState({ status: "loaded", inbox: rows });
        }
      },
      (cause) => {
        if (active) {
          setState({ status: "error", detail: errorMessage(cause) });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  if (state.status === "loading") {
    return (
      <Button size="small" loading disabled>
        {m.inbox_choose()}
      </Button>
    );
  }
  if (state.status === "error") {
    return (
      <Alert
        type="warning"
        title={m.inbox_not_loaded()}
        detail={state.detail}
        action={
          <Button
            size="small"
            disabled={disabled}
            onClick={() => setAttempt((count) => count + 1)}
          >
            {m.retry_action()}
          </Button>
        }
      />
    );
  }
  return (
    <InboxPicker
      inbox={state.inbox}
      onHand={onHand}
      disabled={disabled}
      multiple={multiple}
    />
  );
}
