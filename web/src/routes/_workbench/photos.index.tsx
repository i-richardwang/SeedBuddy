import { createFileRoute } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";

import { InboxPhotosTable } from "../../features/photos/InboxPhotosTable";
import { InboxUpload } from "../../features/photos/InboxUpload";
import { getInboxPhotos, removePhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { documentTitle } from "../../ui/documentTitle";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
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

function PhotosPage() {
  const photos = Route.useLoaderData();
  const confirm = useConfirmDestructive();
  useRouteRefresh(
    5_000,
    photos.some((photo) => photo.dishStatus === "pending"),
  );
  return (
    <Page
      title={m.photos_label()}
      description={m.photos_description()}
      actions={
        photos.length > 0 ? (
          <PageMenu
            label={m.item_actions({ name: m.photos_label() })}
            items={[
              {
                key: "clear",
                icon: Trash2,
                label: m.inbox_clear(),
                danger: true,
                onClick: () => {
                  const digests = photos.map((photo) => photo.digest);
                  confirm({
                    title: m.inbox_clear_confirm({ count: digests.length }),
                    content: m.inbox_clear_description(),
                    confirmLabel: m.inbox_clear(),
                    failure: m.inbox_remove_failed(),
                    onConfirm: () => removePhotos({ data: { digests } }),
                  });
                },
              },
            ]}
          />
        ) : undefined
      }
    >
      <InboxUpload />
      {photos.length > 0 ? <InboxPhotosTable photos={photos} /> : null}
    </Page>
  );
}
