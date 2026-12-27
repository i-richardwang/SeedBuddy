import { Link, linkOptions } from "@tanstack/react-router";
import { Copy, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import type { SampleFilters } from "../../domain/corpus/filters";
import { identifierLabel } from "../../domain/identifiers/schema";
import {
  type getAnnotationImage,
  getAnnotationImageStamp,
  retrySampleInference,
} from "../../functions/review";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { Day } from "../../ui/Day";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";
import { useStep } from "../../ui/hooks/useStep";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { TextLink } from "../../ui/kit/TextLink";
import { toast } from "../../ui/kit/Toast";
import { Stepper } from "../../ui/Stepper";
import { WorkbenchFooter, WorkbenchSection } from "../../ui/shell/Workbench";
import { ImageWorkbench } from "../annotation/ImageWorkbench";
import { useWorkbenchKeys } from "../annotation/keys";
import { imageReturnTarget } from "../annotation/return-to-review";
import type { ImageWorkbenchMenuControls } from "../annotation/types";
import { useRemoveSample } from "./RemoveImageButton";
import { SampleTags, SplitControl } from "./SampleControls";

export type SampleImageView = NonNullable<
  Awaited<ReturnType<typeof getAnnotationImage>>
>;

export type SampleImageSearch = SampleFilters & {
  version?: string;
  show?: "detection";
  task?: string;
  queue?: "pending";
};

const shownPictures = (data: unknown) => {
  const view = data as SampleImageView | undefined;
  return view ? [view.review.ref.digest] : [];
};

export function SampleImageWorkbench({
  view,
  search,
}: {
  view: SampleImageView;
  search: SampleImageSearch;
}) {
  const retry = useAsyncAction();
  const failure = view.failure;
  const remove = useRemoveSample(view.model);
  const returnTarget = imageReturnTarget(view.model.id, search);
  const navigateAfterWrite = useNavigateAfterWrite();
  const { pending, step, warm } = useStep(shownPictures);
  useRefreshOnChange(
    () =>
      getAnnotationImageStamp({
        data: { ...view.review.ref, version: search.version },
      }),
    view.stamp,
    5000,
    view.waiting ||
      view.review.progress !== null ||
      (view.model.area === "dish" && view.dish.status === "pending"),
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
  const copyImageId = async () => {
    try {
      await navigator.clipboard.writeText(view.review.ref.digest);
      toast.success(m.ui_copy_button_copy());
    } catch {
      toast.error(m.ui_text_not_copied());
    }
  };
  const imageMenu = ({ disabled, extraItems }: ImageWorkbenchMenuControls) => (
    <PageMenu
      variant="header"
      disabled={disabled}
      label={m.item_actions({ name: view.review.filename })}
      items={[
        ...(extraItems.length > 0
          ? [...extraItems, { type: "divider" as const }]
          : []),
        {
          key: "copy-id",
          icon: Copy,
          label: m.image_copy_id(),
          onClick: () => void copyImageId(),
        },
        ...(sample
          ? [
              { type: "divider" as const },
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
            ]
          : []),
      ]}
    />
  );

  const contextAlert = failure ? (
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
  ) : view.selectedVersionId ? (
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
  ) : undefined;

  return (
    <ImageWorkbench
      {...view}
      compareDetection={search.show === "detection"}
      title={view.review.filename}
      stepping={pending}
      onNext={go(navigation?.nextPending)}
      context={{
        alert: contextAlert,
        queue: !!view.queue,
        menu: imageMenu,
        sections: view.corpus ? (
          <WorkbenchSection title={m.corpus_samples_tab()}>
            <Descriptions>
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
            </Descriptions>
          </WorkbenchSection>
        ) : undefined,
        detailsCollapsible: true,
        facts: (
          <>
            <DescriptionsItem label={m.image_dimensions_label()}>
              {m.image_dimensions_value({
                width: view.review.width,
                height: view.review.height,
              })}
            </DescriptionsItem>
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
              label={m.image_label()}
              previous={{
                label: m.image_previous(),
                hotkey: "←",
                onClick: previous,
              }}
              next={{
                label: m.image_next(),
                hotkey: "→",
                onClick: next,
              }}
            >
              {m.ui_step_position(navigation.position)}
            </Stepper>
          </WorkbenchFooter>
        ),
      }}
    />
  );
}
