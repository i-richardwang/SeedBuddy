import { createFileRoute } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";

import type { InboxProgress } from "../../domain/photos/read-model";
import { InboxPhotosTable } from "../../features/photos/InboxPhotosTable";
import { InboxUpload } from "../../features/photos/InboxUpload";
import {
  getInboxPhotos,
  getInboxProgress,
  removePhotos,
} from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { documentTitle } from "../../ui/documentTitle";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";
import { Button } from "../../ui/kit/Button";
import { PageHeaderSkeleton, TableSkeleton } from "../../ui/kit/PageSkeleton";
import { Page, PageColumnSkeleton } from "../../ui/Page";

export const Route = createFileRoute("/_workbench/photos/")({
  loader: () => getInboxPhotos(),
  staticData: { crumbs: () => [{ label: m.photos_label() }] },
  head: () => ({
    meta: [{ title: documentTitle(m.photos_label()) }],
  }),
  pendingComponent: () => (
    <PageColumnSkeleton>
      <PageHeaderSkeleton description />
      <TableSkeleton />
    </PageColumnSkeleton>
  ),
  component: PhotosPage,
});

function progressKey({ photos, waiting }: InboxProgress): string {
  return `${photos}:${waiting.join()}`;
}

function PhotosPage() {
  const photos = Route.useLoaderData();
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
      {photos.length > 0 ? <InboxPhotosTable photos={photos} /> : null}
    </Page>
  );
}
