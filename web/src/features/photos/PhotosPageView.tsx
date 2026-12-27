import { Trash2 } from "lucide-react";
import { useState } from "react";

import type { Model } from "../../domain/models/schema";
import type { InboxPhoto, InboxProgress } from "../../domain/photos/read-model";
import { getInboxProgress, removePhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";
import { Button } from "../../ui/kit/Button";
import { Page } from "../../ui/Page";
import { InboxPhotosTable } from "./InboxPhotosTable";
import { InboxSelectionBar } from "./InboxSelectionBar";
import { InboxUpload } from "./InboxUpload";

function progressKey({ photos, waiting }: InboxProgress): string {
  return `${photos}:${waiting.join()}`;
}

export function PhotosPageView({
  photos,
  models,
  experiments,
}: {
  photos: InboxPhoto[];
  models: readonly Pick<Model, "id" | "name">[];
  experiments: readonly { id: string; name: string }[];
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const confirm = useConfirmDestructive();
  const waiting = photos
    .filter((photo) => photo.dishStatus === "pending")
    .map((photo) => photo.digest)
    .sort();
  useRefreshOnChange(
    async () => progressKey(await getInboxProgress()),
    progressKey({ photos: photos.length, waiting }),
    5_000,
    waiting.length > 0,
  );
  return (
    <Page
      title={m.photos_label()}
      description={m.photos_description()}
      actions={
        photos.length > 0 ? (
          <Button
            danger
            type="text"
            icon={Trash2}
            onClick={() => {
              const digests = photos.map((photo) => photo.digest);
              confirm({
                title: m.inbox_clear_confirm({ count: digests.length }),
                content: m.inbox_clear_description(),
                confirmLabel: m.inbox_clear(),
                failure: m.inbox_remove_failed(),
                onConfirm: () => removePhotos({ data: { digests } }),
              });
            }}
          >
            {m.inbox_clear()}
          </Button>
        ) : undefined
      }
    >
      <InboxUpload />
      {photos.length > 0 ? (
        <InboxPhotosTable
          photos={photos}
          selected={selected}
          setSelected={setSelected}
        />
      ) : null}
      <InboxSelectionBar
        photos={photos.filter((photo) => selected.has(photo.digest))}
        experiments={experiments}
        models={models}
        onClear={() => setSelected(new Set())}
      />
    </Page>
  );
}
