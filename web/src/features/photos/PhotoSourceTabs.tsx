import { Images, LoaderCircle, Search, SearchX } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import type { InboxPhoto } from "../../domain/photos/read-model";
import { getInboxPhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { errorMessage } from "../../ui/errors";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Checkbox } from "../../ui/kit/Checkbox";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { OptionRow } from "../../ui/kit/OptionRow";
import { PreviewThumb } from "../../ui/kit/PreviewThumb";
import { Tabs } from "../../ui/kit/Tabs";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { Timestamp } from "../../ui/Timestamp";
import { previewSrc } from "../../ui/viewport/picture";
import { ImageDropZone, PhotosOnHandList } from "../upload/ImageDropZone";
import type { PhotoOnHand } from "../upload/photos-on-hand";
import type { PhotosOnHandView } from "../upload/usePhotosOnHand";

export type PhotoSource = "upload" | "inbox";

interface ExtraSource<Key extends string> {
  key: Key;
  label: string;
  disabled?: boolean;
  /** Replaces the photo panels while this tab is active. */
  content: ReactNode;
}

type InboxState =
  | { status: "loading" }
  | { status: "loaded"; inbox: readonly InboxPhoto[] }
  | { status: "error"; detail: string };

/** Reads the photo inbox once per mount; a dialog that already loaded it passes `preloaded` and nothing is fetched. */
function useInboxPhotos(preloaded: readonly InboxPhoto[] | undefined) {
  const fetches = preloaded === undefined;
  const [state, setState] = useState<InboxState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!fetches) return;
    let active = true;
    setState({ status: "loading" });
    getInboxPhotos().then(
      (rows) => {
        if (active) setState({ status: "loaded", inbox: rows });
      },
      (cause) => {
        if (active) setState({ status: "error", detail: errorMessage(cause) });
      },
    );
    return () => {
      active = false;
    };
  }, [fetches, attempt]);
  return {
    state: preloaded
      ? ({ status: "loaded", inbox: preloaded } as const)
      : state,
    retry: () => setAttempt((count) => count + 1),
  };
}

/** Uploads and inbox selections share one list of staged photos across tabs. */
export function PhotoSourceTabs<Extra extends string = never>({
  label,
  onHand,
  multiple,
  disabled,
  inbox,
  batchRecords,
  annotate,
  extraTabs = [],
  tab,
  onTabChange,
}: {
  label: string;
  onHand: PhotosOnHandView;
  multiple: boolean;
  disabled: boolean;
  /** Inbox photos the dialog already loaded. */
  inbox?: readonly InboxPhoto[];
  /** Whether `onHand` takes the record of a sorted batch with its uploads. */
  batchRecords?: boolean;
  annotate?: (photo: PhotoOnHand) => ReactNode;
  extraTabs?: readonly ExtraSource<Extra>[];
} & (
  | {
      tab: PhotoSource | Extra;
      onTabChange: (tab: PhotoSource | Extra) => void;
    }
  | { tab?: never; onTabChange?: never }
)) {
  const { state, retry } = useInboxPhotos(inbox);
  const [own, setOwn] = useState<PhotoSource | Extra>("upload");
  const active = tab ?? own;
  const extra = extraTabs.find((item) => item.key === active);

  const count = state.status === "loaded" ? state.inbox.length : null;
  const inboxDigests =
    state.status === "loaded"
      ? new Set(state.inbox.map((photo) => photo.digest))
      : null;
  // The inbox rows already show stored picks. The shared list supplies progress, errors and annotations.
  const hasOutsideInbox = onHand.photos.some(
    (photo) =>
      photo.state.status !== "stored" ||
      (inboxDigests !== null && !inboxDigests.has(photo.state.digest)),
  );
  const showOnHand =
    active === "upload" || annotate !== undefined || hasOutsideInbox;

  return (
    <Flexbox gap={12}>
      <Tabs<PhotoSource | Extra>
        aria-label={label}
        activeKey={active}
        onChange={onTabChange ?? setOwn}
        items={[
          { key: "upload", label: m.photo_source_upload(), disabled },
          {
            key: "inbox",
            label: (
              <>
                {m.photos_label()}
                {count !== null ? (
                  <Tag size="small">{formatCount(count)}</Tag>
                ) : null}
              </>
            ),
            disabled,
          },
          ...extraTabs.map((item) => ({
            key: item.key,
            label: item.label,
            disabled: disabled || item.disabled,
          })),
        ]}
      />
      {extra ? (
        extra.content
      ) : (
        <>
          {active === "upload" ? (
            <ImageDropZone
              photos={onHand.photos}
              onUpload={onHand.upload}
              onRemove={onHand.remove}
              disabled={disabled}
              multiple={multiple}
              batchRecords={batchRecords}
            />
          ) : (
            <InboxPanel
              state={state}
              onRetry={retry}
              onHand={onHand}
              multiple={multiple}
              disabled={disabled}
            />
          )}
          {showOnHand ? (
            <PhotosOnHandList
              photos={onHand.photos}
              onRemove={onHand.remove}
              onRetry={onHand.retry}
              disabled={disabled}
              annotate={annotate}
            />
          ) : null}
        </>
      )}
    </Flexbox>
  );
}

function InboxPanel({
  state,
  onRetry,
  onHand,
  multiple,
  disabled,
}: {
  state: InboxState;
  onRetry: () => void;
  onHand: PhotosOnHandView;
  multiple: boolean;
  disabled: boolean;
}) {
  if (state.status === "loading") {
    return (
      <Flexbox
        horizontal
        align="center"
        justify="center"
        gap={8}
        className="py-8"
        role="status"
        aria-live="polite"
      >
        <Text as="span" size="xs" type="tertiary" className="flex">
          <Icon icon={LoaderCircle} size={14} spin />
        </Text>
        <Text as="span" size="xs" type="secondary">
          {m.ui_page_loading()}
        </Text>
      </Flexbox>
    );
  }
  if (state.status === "error") {
    return (
      <Alert
        type="warning"
        title={m.inbox_not_loaded()}
        detail={state.detail}
        action={
          <Button size="small" disabled={disabled} onClick={onRetry}>
            {m.retry_action()}
          </Button>
        }
      />
    );
  }
  if (!state.inbox.length) {
    return <Empty icon={Images} title={m.inbox_empty()} />;
  }
  return (
    <InboxPhotoList
      photos={state.inbox}
      onHand={onHand}
      multiple={multiple}
      disabled={disabled}
    />
  );
}

function InboxPhotoList({
  photos,
  onHand,
  multiple,
  disabled,
}: {
  photos: readonly InboxPhoto[];
  onHand: PhotosOnHandView;
  multiple: boolean;
  disabled: boolean;
}) {
  const groupName = useId();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = photos.filter((photo) =>
    photo.filename.toLowerCase().includes(needle),
  );
  const heldDigests = new Set(
    onHand.photos.flatMap((photo) =>
      photo.state.status === "stored" ? [photo.state.digest] : [],
    ),
  );
  const inboxDigests = new Set(photos.map((photo) => photo.digest));
  const release = (digests: Iterable<string>) => {
    const targets = new Set(digests);
    for (const photo of onHand.photos) {
      if (photo.state.status === "stored" && targets.has(photo.state.digest)) {
        onHand.remove(photo.id);
      }
    }
  };
  const pickOnly = (photo: InboxPhoto) => {
    for (const held of onHand.photos) onHand.remove(held.id);
    onHand.take([photo]);
  };
  const takenFromInbox = [...heldDigests].filter((digest) =>
    inboxDigests.has(digest),
  );

  return (
    <Flexbox gap={12}>
      <Input
        type="search"
        prefix={<Icon icon={Search} size={14} />}
        aria-label={m.inbox_search()}
        placeholder={m.inbox_search()}
        value={query}
        disabled={disabled}
        onValueChange={setQuery}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      {multiple ? (
        <Flexbox horizontal gap={8}>
          <Button
            size="small"
            disabled={disabled || !shown.length}
            onClick={() => onHand.take(shown)}
          >
            {m.ui_table_select_all()}
          </Button>
          <Button
            size="small"
            disabled={disabled || takenFromInbox.length === 0}
            onClick={() => release(takenFromInbox)}
          >
            {m.ui_selection_clear()}
          </Button>
        </Flexbox>
      ) : null}
      {!shown.length ? (
        <Empty icon={SearchX} title={m.inbox_no_matches()} />
      ) : (
        <Block
          variant="outlined"
          padding={0}
          className="max-h-96 overflow-y-auto"
        >
          <fieldset
            className="min-w-0 divide-y divide-border-secondary"
            aria-label={m.photos_label()}
          >
            {shown.map((photo) =>
              multiple ? (
                <Checkbox
                  key={photo.digest}
                  block
                  checked={heldDigests.has(photo.digest)}
                  disabled={disabled}
                  onChange={(on) => {
                    if (on) onHand.take([photo]);
                    else release([photo.digest]);
                  }}
                >
                  <InboxPhotoLabel photo={photo} />
                </Checkbox>
              ) : (
                <OptionRow
                  key={photo.digest}
                  name={groupName}
                  checked={heldDigests.has(photo.digest)}
                  disabled={disabled}
                  onSelect={() => pickOnly(photo)}
                >
                  <InboxPhotoLabel photo={photo} />
                </OptionRow>
              ),
            )}
          </fieldset>
        </Block>
      )}
    </Flexbox>
  );
}

function InboxPhotoLabel({ photo }: { photo: InboxPhoto }) {
  return (
    <Flexbox as="span" horizontal align="center" gap={8} className="min-w-0">
      <PreviewThumb src={previewSrc(photo.digest)} alt="" />
      <Flexbox as="span" gap={4} className="min-w-0 flex-1">
        <OverflowTooltip title={photo.filename}>
          <Text as="span" ellipsis>
            {photo.filename}
          </Text>
        </OverflowTooltip>
        <Text as="span" size="xs" type="secondary">
          <Timestamp value={photo.addedAt} />
        </Text>
      </Flexbox>
    </Flexbox>
  );
}
