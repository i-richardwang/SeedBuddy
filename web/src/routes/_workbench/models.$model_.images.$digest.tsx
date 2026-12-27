import {
  createFileRoute,
  defaultStringifySearch,
  notFound,
} from "@tanstack/react-router";
import { z } from "zod";

import { sampleFiltersSchema } from "../../domain/corpus/filters";
import { resourceIdSchema } from "../../domain/identifiers/schema";
import { imageDigestSchema } from "../../domain/images/schema";
import { ImageWorkbenchSkeleton } from "../../features/annotation/ImageWorkbench";
import { imageReturnTarget } from "../../features/annotation/return-to-review";
import {
  type SampleImageView,
  SampleImageWorkbench,
} from "../../features/corpus/SampleImageWorkbench";
import { modelCrumbs } from "../../features/models/crumbs";
import { getAnnotationImage } from "../../functions/review";
import { documentTitle } from "../../ui/documentTitle";

const imageSearchSchema = z.object({
  ...sampleFiltersSchema.shape,
  version: resourceIdSchema.optional().catch(undefined),
  show: z.literal("detection").optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
  queue: z.literal("pending").optional().catch(undefined),
});

export const Route = createFileRoute(
  "/_workbench/models/$model_/images/$digest",
)({
  validateSearch: imageSearchSchema,
  loaderDeps: ({ search }) => ({
    queue: search.queue,
    task: search.task,
    tag: search.tag,
    split: search.split,
    filter: search.filter,
    q: search.q,
    version: search.version,
  }),
  loader: async ({ params, deps }) => {
    if (!imageDigestSchema.safeParse(params.digest).success) throw notFound();
    const view = await getAnnotationImage({
      data: {
        modelId: params.model,
        digest: params.digest,
        ...deps,
      },
    });
    if (!view) throw notFound();
    return view;
  },
  staticData: {
    crumbs: ({ loaderData, search }) => {
      const view = loaderData as SampleImageView;
      const returnTarget = imageReturnTarget(
        view.model.id,
        search as z.infer<typeof imageSearchSchema>,
      );
      const query = defaultStringifySearch(returnTarget.search);
      const [modelsCrumb, modelCrumb] = modelCrumbs(view.model);
      return [
        modelsCrumb!,
        { ...modelCrumb!, href: `/models/${view.model.id}${query}` },
        { label: view.review.filename },
      ];
    },
  },
  head: ({ loaderData }) => ({
    meta: [{ title: documentTitle(loaderData?.review.filename) }],
  }),
  pendingComponent: ImageWorkbenchSkeleton,
  component: AnnotationImage,
});

function AnnotationImage() {
  const view = Route.useLoaderData();
  const search = Route.useSearch();
  return <SampleImageWorkbench view={view} search={search} />;
}
