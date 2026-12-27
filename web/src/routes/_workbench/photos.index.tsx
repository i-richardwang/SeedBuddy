import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { PhotosPageView } from "../../features/photos/PhotosPageView";
import { getModelOptions } from "../../functions/models";
import { getInboxPhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { PageHeaderSkeleton, TableSkeleton } from "../../ui/kit/PageSkeleton";
import { PageColumnSkeleton } from "../../ui/Page";

export const Route = createFileRoute("/_workbench/photos/")({
  loader: () => Promise.all([getInboxPhotos(), getModelOptions()]),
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

const workbench = getRouteApi("/_workbench");

function PhotosPage() {
  const [photos, models] = Route.useLoaderData();
  const { experiments } = workbench.useLoaderData();
  return (
    <PhotosPageView photos={photos} models={models} experiments={experiments} />
  );
}
