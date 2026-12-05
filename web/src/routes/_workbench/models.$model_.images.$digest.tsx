import {
  createFileRoute,
  Link,
  linkOptions,
  notFound,
} from "@tanstack/react-router";
import { ArrowLeft, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { z } from "zod";

import { sampleFiltersSchema } from "../../domain/corpus/filters";
import {
  identifierLabel,
  resourceIdSchema,
} from "../../domain/identifiers/schema";
import { imageDigestSchema } from "../../domain/images/schema";
import {
  ImageWorkbench,
  ImageWorkbenchSkeleton,
} from "../../features/annotation/ImageWorkbench";
import { useWorkbenchKeys } from "../../features/annotation/keys";
import { imageReturnTarget } from "../../features/annotation/return-to-review";
import { useRemoveSample } from "../../features/corpus/RemoveImageButton";
import { SampleTags, SplitControl } from "../../features/corpus/SampleControls";
import { modelCrumbs } from "../../features/models/crumbs";
import {
  getAnnotationImage,
  retrySampleInference,
} from "../../functions/review";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { Day } from "../../ui/Day";
import { documentTitle } from "../../ui/documentTitle";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { useStep } from "../../ui/hooks/useStep";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { DescriptionsItem } from "../../ui/kit/Descriptions";
import { Flexbox } from "../../ui/kit/Flex";
import { TextLink } from "../../ui/kit/TextLink";
import { Stepper } from "../../ui/Stepper";
import { WorkbenchFooter } from "../../ui/shell/Workbench";

type ImageView = NonNullable<Awaited<ReturnType<typeof getAnnotationImage>>>;
const shownPictures = (data: unknown) => {
  const view = data as ImageView | undefined;
  return view ? [view.review.ref.digest] : [];
};

export const Route = createFileRoute(
  "/_workbench/models/$model_/images/$digest",
)({
  validateSearch: z.object({
    ...sampleFiltersSchema.shape,
    version: resourceIdSchema.optional().catch(undefined),
    show: z.literal("detection").optional().catch(undefined),
    task: z.uuid().optional().catch(undefined),
    queue: z.literal("pending").optional().catch(undefined),
  }),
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
    crumbs: ({ loaderData }) => {
      const view = loaderData as ImageView;
      return [...modelCrumbs(view.model), { label: view.review.filename }];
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
  const retry = useAsyncAction();
  const failure = view.failure;
  const remove = useRemoveSample(view.model);
  const returnTarget = imageReturnTarget(view.model.id, search);
  const navigateAfterWrite = useNavigateAfterWrite();
  const { pending, step, warm } = useStep(shownPictures);
  useRouteRefresh(
    5000,
    !failure &&
      !view.versionRetired &&
      (view.waiting ||
        view.review.progress !== null ||
        (view.model.area === "dish" && view.dish.status === "pending")),
  );
  const targetOf = (digest?: string) =>
    digest
      ? linkOptions({
          to: "/models/$model/images/$digest",
          params: { model: view.model.id, digest },
          search,
        })
      : undefined;
  const navigation = view.queue ?? view.corpus?.steps;
  const previousTarget = targetOf(navigation?.previous);
  const nextTarget = targetOf(navigation?.next);
  const warmNeighbors = useEffectEvent(() => {
    for (const target of [previousTarget, nextTarget]) {
      if (target) void warm(target);
    }
  });
  useEffect(() => warmNeighbors(), [view.review.ref.digest]);
  const go = (digest?: string) => {
    const target = targetOf(digest);
    return target ? () => step(target) : undefined;
  };
  const previous = go(navigation?.previous);
  const next = go(navigation?.next);
  useWorkbenchKeys({ ArrowLeft: previous, ArrowRight: next });

  const sample = view.corpus?.sample;
  const removeMenu = sample ? (
    <PageMenu
      label={m.item_actions({ name: sample.filename })}
      items={[
        {
          key: "remove",
          icon: Trash2,
          danger: true,
          label: m.remove_action(),
          onClick: () =>
            remove(sample, () => {
              void navigateAfterWrite(
                targetOf(navigation?.next ?? navigation?.previous) ??
                  returnTarget,
              );
            }),
        },
      ]}
    />
  ) : undefined;

  return (
    <ImageWorkbench
      {...view}
      compareDetection={search.show === "detection"}
      title={view.review.filename}
      stepping={pending}
      onNext={go(navigation?.nextPending)}
      context={{
        alert:
          failure || view.selectedVersionId ? (
            <Flexbox gap={8}>
              {failure && (
                <Alert
                  type="error"
                  title={m.sample_inference_failed()}
                  detail={failure.error ?? undefined}
                  action={
                    <Button
                      size="small"
                      loading={retry.busy}
                      onClick={() =>
                        void retry.run(
                          () =>
                            retrySampleInference({
                              data: {
                                digest: view.review.ref.digest,
                                versionId: failure.versionId,
                              },
                            }),
                          m.sample_retry_failed(),
                        )
                      }
                    >
                      {m.retry_action()}
                    </Button>
                  }
                />
              )}
              {view.selectedVersionId && (
                <Alert
                  type="info"
                  title={m.version_image_inspecting({
                    version: identifierLabel(view.selectedVersionId),
                  })}
                  action={
                    <Button
                      size="small"
                      render={
                        <Link
                          to="/models/$model"
                          params={{ model: view.model.id }}
                          search={{ version: view.selectedVersionId }}
                        />
                      }
                    >
                      {m.version_image_return()}
                    </Button>
                  }
                />
              )}
            </Flexbox>
          ) : undefined,
        queue: !!view.queue,
        menu: removeMenu,
        facts: (
          <>
            <DescriptionsItem label={m.image_dimensions_label()}>
              {m.image_dimensions_value({
                width: view.review.width,
                height: view.review.height,
              })}
            </DescriptionsItem>
            {view.corpus && (
              <>
                {view.model.area === "dish" && (
                  <DescriptionsItem label={m.corpus_dish_label()}>
                    {view.corpus.sample.dish
                      ? m.corpus_dish()
                      : m.corpus_dish_absent()}
                  </DescriptionsItem>
                )}
                <DescriptionsItem label={m.image_split()}>
                  <SplitControl
                    model={view.model.id}
                    sample={view.corpus.sample}
                  />
                </DescriptionsItem>
                {view.corpus.tags.length > 0 ? (
                  <DescriptionsItem label={m.corpus_tags()}>
                    <SampleTags
                      model={view.model.id}
                      tags={view.corpus.tags}
                      sample={view.corpus.sample}
                    />
                  </DescriptionsItem>
                ) : null}
              </>
            )}
            {view.provenance.map((origin) => (
              <DescriptionsItem
                key={`${origin.experiment}:${origin.unit}:${origin.observation}`}
                label={m.experiment_column_experiment()}
              >
                <TextLink
                  render={
                    <Link
                      to="/experiments/$experiment/$unit"
                      params={{
                        experiment: origin.experiment,
                        unit: origin.unit,
                      }}
                      search={{
                        observation: origin.observation,
                        treatment: undefined,
                      }}
                    />
                  }
                >
                  {origin.name} · {origin.code} ·{" "}
                  <Day value={origin.observedOn} />
                </TextLink>
              </DescriptionsItem>
            ))}
          </>
        ),
        actions: (
          <Button
            type="text"
            icon={ArrowLeft}
            render={<Link {...returnTarget} />}
          >
            {search.task
              ? m.batch_return_review()
              : view.queue
                ? m.ai_pending_images_tab()
                : m.corpus_samples()}
          </Button>
        ),
        steps: navigation && (
          <WorkbenchFooter
            label={
              search.task
                ? m.ai_tasks_tab()
                : view.queue
                  ? m.ai_pending_images_tab()
                  : m.corpus_samples()
            }
          >
            <Stepper
              previous={{ label: m.image_previous(), onClick: previous }}
              next={{ label: m.image_next(), onClick: next }}
            >
              {m.ui_step_position(navigation.position)}
            </Stepper>
          </WorkbenchFooter>
        ),
      }}
    />
  );
}
