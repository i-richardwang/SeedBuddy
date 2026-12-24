import { ArrowLeft, BookmarkPlus, Download } from "lucide-react";
import { useState } from "react";

import type { ArchiveGaps } from "../../domain/experiments/read-model";
import type { ResultRelease } from "../../domain/experiments/releases";
import type {
  ResultDiff,
  ResultOverview,
} from "../../domain/experiments/result";
import type { Experiment } from "../../domain/experiments/schema";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { summaryMeasure } from "../../domain/experiments/summary";
import {
  getExperimentArchiveGaps,
  getExperimentReleases,
  getReleaseComparison,
  getReleaseSummary,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { found } from "../../ui/found";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Drawer } from "../../ui/kit/Drawer";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { Select } from "../../ui/kit/Select";
import { Text } from "../../ui/kit/Text";
import { Timestamp } from "../../ui/Timestamp";
import { releaseLabel } from "./labels";
import { PublishReleaseDialog } from "./PublishReleaseDialog";
import { ResultDiffView } from "./ResultDiffView";
import { SummaryMeasures, SummaryTable } from "./SummaryTable";

// Stands for the experiment as it reads now, which has no release of its own.
const CURRENT = "current";

interface Comparison {
  before: string;
  /** Null for the experiment as it reads now. */
  after: string | null;
  diff: ResultDiff;
}

export function readReleases(experiment: string): Promise<ResultRelease[]> {
  return getExperimentReleases({ data: { experiment } });
}

/** One release and what it kept. */
interface ReleaseView {
  release: ResultRelease;
  overview: ResultOverview;
}

/** The experiment's published results: publish one, look into one, or see what changed. */
export function ReleasesDrawer({
  experiment,
  hasRecords,
  initial,
  open,
  onClose,
}: {
  experiment: Experiment;
  hasRecords: boolean;
  /** Newest first, as read when the drawer opened. */
  initial: readonly ResultRelease[];
  open: boolean;
  onClose: () => void;
}) {
  const [read, setRead] = useState(initial);
  const [published, setPublished] = useState<readonly ResultRelease[]>([]);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [view, setView] = useState<ReleaseView | null>(null);
  // Opening the drawer again reads the list again.
  if (read !== initial) {
    setRead(initial);
    setPublished([]);
    setComparison(null);
    setView(null);
  }
  const releases = [...published, ...initial];
  const reading = useAsyncAction();
  const publishing = useLoadedDialog<{ gaps: ArchiveGaps }>();
  const compare = (before: string, after: string | null) =>
    void reading.run(
      () =>
        getReleaseComparison({
          data: { experiment: experiment.id, before, after },
        }),
      m.release_comparison_not_loaded(),
      {
        invalidate: false,
        onSuccess: (diff) => setComparison({ before, after, diff }),
      },
    );
  const look = (release: ResultRelease) =>
    void reading.run(
      async () =>
        found(
          await getReleaseSummary({
            data: { experiment: experiment.id, release: release.id },
          }),
        ),
      m.release_not_loaded(),
      {
        invalidate: false,
        onSuccess: (overview) => setView({ release, overview }),
      },
    );
  const inList = !comparison && !view;
  return (
    <>
      <Drawer
        open={open}
        width={760}
        title={
          comparison
            ? m.release_compare_title()
            : view
              ? releaseLabel(view.release)
              : m.releases_label()
        }
        onClose={onClose}
        footer={
          !inList ? null : (
            <Button
              type="primary"
              icon={BookmarkPlus}
              disabled={!hasRecords}
              loading={publishing.loading}
              onClick={() =>
                publishing.show(
                  "gaps",
                  async () =>
                    found(
                      await getExperimentArchiveGaps({
                        data: { experiment: experiment.id },
                      }),
                    ),
                  m.release_not_published(),
                )
              }
            >
              {m.release_publish()}
            </Button>
          )
        }
      >
        {comparison ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col items-start gap-2">
              <BackToReleases onClick={() => setComparison(null)} />
              <div className="flex w-full items-center gap-2">
                <Select
                  className="min-w-0 flex-1"
                  aria-label={m.release_compare_before()}
                  size="small"
                  popupWidth="content"
                  disabled={reading.busy}
                  options={releases.map((release) => ({
                    value: release.id,
                    label: releaseLabel(release),
                    disabled: release.id === comparison.after,
                  }))}
                  value={comparison.before}
                  onChange={(before) => compare(before, comparison.after)}
                />
                <Text as="span" type="tertiary" aria-hidden>
                  →
                </Text>
                <Select
                  className="min-w-0 flex-1"
                  aria-label={m.release_compare_after()}
                  size="small"
                  popupWidth="content"
                  disabled={reading.busy}
                  options={[
                    { value: CURRENT, label: m.release_current() },
                    ...releases.map((release) => ({
                      value: release.id,
                      label: releaseLabel(release),
                      disabled: release.id === comparison.before,
                    })),
                  ]}
                  value={comparison.after ?? CURRENT}
                  onChange={(after) =>
                    compare(comparison.before, after === CURRENT ? null : after)
                  }
                />
              </div>
            </div>
            <ResultDiffView
              // Another comparison starts its long list from the top.
              key={`${comparison.before}:${comparison.after}`}
              diff={comparison.diff}
              modelId={experiment.modelId}
            />
          </div>
        ) : view ? (
          <ReleaseResult
            {...view}
            experiment={experiment.id}
            onBack={() => setView(null)}
          />
        ) : releases.length === 0 ? (
          <EmptyPlace variant="outlined">
            <Empty
              title={m.releases_empty()}
              description={m.release_description()}
            />
          </EmptyPlace>
        ) : (
          <ol className="flex flex-col gap-2">
            {releases.map((release) => (
              <li key={release.id}>
                <ReleaseItem
                  experiment={experiment.id}
                  release={release}
                  busy={reading.busy}
                  onView={() => look(release)}
                  onCompare={() => compare(release.id, null)}
                />
              </li>
            ))}
          </ol>
        )}
      </Drawer>
      {publishing.last ? (
        <PublishReleaseDialog
          experiment={experiment.id}
          gaps={publishing.last.value}
          open={publishing.open}
          onClose={publishing.close}
          onPublished={(release) =>
            setPublished((previous) => [release, ...previous])
          }
        />
      ) : null}
    </>
  );
}

function BackToReleases({ onClick }: { onClick: () => void }) {
  return (
    <Button
      type="text"
      size="small"
      flush="start"
      icon={ArrowLeft}
      onClick={onClick}
    >
      {m.releases_label()}
    </Button>
  );
}

/** What a release kept. Its numbers open their evidence as today's do. */
function ReleaseResult({
  experiment,
  release,
  overview: {
    design: { experiment: subject, treatments, observations },
    summary,
    fingerprint,
  },
  onBack,
}: ReleaseView & { experiment: string; onBack: () => void }) {
  const last = observations.at(-1);
  const [measure, setMeasure] = useState<SummaryMeasure>(() =>
    last ? summaryMeasure(summary, last.id) : "count",
  );
  return (
    <div className="flex flex-col items-start gap-5">
      <BackToReleases onClick={onBack} />
      <div className="flex w-full flex-col gap-3">
        <SummaryMeasures
          measurement={subject.measurement}
          modelId={subject.modelId}
          measure={measure}
          onChange={setMeasure}
        />
        <SummaryTable
          source={{ experiment, release: release.id, fingerprint }}
          treatments={treatments}
          observations={observations}
          summary={summary}
          measurement={subject.measurement}
          modelId={subject.modelId}
          measure={measure}
        />
      </div>
    </div>
  );
}

function ReleaseItem({
  experiment,
  release,
  busy,
  onView,
  onCompare,
}: {
  experiment: string;
  release: ResultRelease;
  busy: boolean;
  onView: () => void;
  onCompare: () => void;
}) {
  const files = `/experiments/${experiment}/releases/${release.id}`;
  const label = releaseLabel(release);
  // The rows repeat these buttons, so each says which version it is for.
  const of = <span className="sr-only"> {label}</span>;
  return (
    <Block variant="filled" padding={12} gap={8}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <Text weight="medium">{label}</Text>
        <Text as="span" size="xs" type="tertiary">
          {release.createdBy === null ? null : (
            <>
              {release.createdBy}
              {" · "}
            </>
          )}
          <Timestamp value={release.createdAt} />
        </Text>
      </div>
      {release.note ? (
        <Text size="xs" type="secondary" className="whitespace-pre-wrap">
          {release.note}
        </Text>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="small" disabled={busy} onClick={onView}>
          {m.release_view()}
          {of}
        </Button>
        <Button
          size="small"
          icon={Download}
          render={<a href={`${files}/workbook`} download />}
        >
          {m.experiment_export()}
          {of}
        </Button>
        <Button
          size="small"
          icon={Download}
          render={<a href={`${files}/records.csv`} download />}
        >
          {m.experiment_export_long()}
          {of}
        </Button>
        <Button size="small" type="text" disabled={busy} onClick={onCompare}>
          {m.release_compare_current()}
          {of}
        </Button>
      </div>
    </Block>
  );
}
