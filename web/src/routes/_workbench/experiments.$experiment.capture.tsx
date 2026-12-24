import {
  createFileRoute,
  Link,
  notFound,
  redirect,
} from "@tanstack/react-router";
import { CalendarDays, Camera } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import type { ExperimentFrame } from "../../domain/experiments/read-model";
import {
  experimentIdSchema,
  observationIdSchema,
  treatmentIdSchema,
  unitIdSchema,
} from "../../domain/experiments/schema";
import { CaptureDayDialog } from "../../features/experiments/CaptureDayDialog";
import { observationLabel } from "../../features/experiments/labels";
import { UnitCapture } from "../../features/experiments/UnitCapture";
import { getExperimentPage, getPhotoSlots } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { Button } from "../../ui/kit/Button";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { PageHeaderSkeleton } from "../../ui/kit/PageSkeleton";
import { Skeleton } from "../../ui/kit/Skeleton";
import { Page, PageColumnSkeleton } from "../../ui/Page";

// The unit is part of the address: a phone may reload the page while its camera is open.
const captureSearchSchema = z.object({
  observation: observationIdSchema.optional().catch(undefined),
  treatment: treatmentIdSchema.optional().catch(undefined),
  unit: unitIdSchema.optional().catch(undefined),
});

export const Route = createFileRoute(
  "/_workbench/experiments/$experiment/capture",
)({
  validateSearch: captureSearchSchema,
  loaderDeps: ({ search }) => ({ observation: search.observation }),
  loader: async ({ params, deps: { observation } }) => {
    const { experiment } = params;
    if (!experimentIdSchema.safeParse(experiment).success) throw notFound();
    const [page, slots] = await Promise.all([
      getExperimentPage({
        data: { experiment, view: { tab: "treatments" } },
      }),
      observation ? getPhotoSlots({ data: { experiment, observation } }) : null,
    ]);
    if (!page || !("frame" in page)) throw notFound();
    const { frame } = page;
    if (frame.experiment.archivedAt !== null) {
      throw redirect({ to: "/experiments/$experiment", params, replace: true });
    }
    return { frame, slots };
  },
  staticData: {
    crumbs: ({ loaderData }) => {
      const { frame } = loaderData as { frame: ExperimentFrame };
      return [
        { label: m.experiments_label(), href: "/experiments" },
        {
          label: frame.experiment.name,
          href: `/experiments/${frame.experiment.id}`,
        },
        { label: m.capture_title() },
      ];
    },
  },
  head: () => ({ meta: [{ title: documentTitle(m.capture_title()) }] }),
  pendingComponent: () => (
    <PageColumnSkeleton>
      <PageHeaderSkeleton />
      <Skeleton height="24em" />
    </PageColumnSkeleton>
  ),
  component: CapturePage,
});

function CapturePage() {
  const { frame, slots } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [choosing, setChoosing] = useState(false);
  const { experiment, observations, treatments } = frame;
  const observation = slots
    ? observations.find((item) => item.id === search.observation)
    : undefined;
  const chooseDay = () => setChoosing(true);

  return (
    <Page
      title={m.capture_title()}
      actions={
        observation ? (
          <Button icon={CalendarDays} onClick={chooseDay}>
            {observationLabel(observation)}
          </Button>
        ) : undefined
      }
    >
      {observation && slots ? (
        <UnitCapture
          key={observation.id}
          experiment={experiment.id}
          observation={observation}
          observations={observations}
          treatments={treatments}
          slots={slots}
          treatment={search.treatment}
          unit={search.unit}
          finish={
            <Button
              render={
                <Link
                  to="/experiments/$experiment"
                  params={{ experiment: experiment.id }}
                />
              }
            >
              {m.capture_finish()}
            </Button>
          }
          onTreatment={(treatment) =>
            void navigate({
              search: { observation: observation.id, treatment },
              replace: true,
            })
          }
          onUnit={(unit) =>
            void navigate({
              search: (previous) => ({ ...previous, unit }),
              replace: true,
            })
          }
        />
      ) : (
        <EmptyPlace variant="outlined">
          <Empty
            icon={Camera}
            title={m.capture_no_day()}
            description={m.capture_description()}
            action={
              <Button type="primary" onClick={chooseDay}>
                {m.capture_choose_day()}
              </Button>
            }
          />
        </EmptyPlace>
      )}
      <CaptureDayDialog
        experiment={experiment}
        observations={observations}
        open={choosing}
        onClose={() => setChoosing(false)}
      />
    </Page>
  );
}
