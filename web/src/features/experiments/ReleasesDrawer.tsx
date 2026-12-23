import { ArrowLeft, BookmarkPlus, Download } from "lucide-react";
import { useState } from "react";

import type { ArchiveGaps } from "../../domain/experiments/read-model";
import type { ResultDiff } from "../../domain/experiments/release-diff";
import type { ResultRelease } from "../../domain/experiments/releases";
import type { Experiment } from "../../domain/experiments/schema";
import {
  getExperimentArchiveGaps,
  getExperimentReleases,
  getReleaseComparison,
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

/** The experiment's published results: publish one, take one's files again, or see what changed. */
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
  // Opening the drawer again reads the list again.
  if (read !== initial) {
    setRead(initial);
    setPublished([]);
    setComparison(null);
  }
  const releases = [...published, ...initial];
  const comparing = useAsyncAction();
  const publishing = useLoadedDialog<{ gaps: ArchiveGaps }>();
  const compare = (before: string, after: string | null) =>
    void comparing.run(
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
  return (
    <>
      <Drawer
        open={open}
        width={760}
        title={comparison ? m.release_compare_title() : m.releases_label()}
        onClose={onClose}
        footer={
          comparison ? null : (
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
              <Button
                type="text"
                size="small"
                flush="start"
                icon={ArrowLeft}
                onClick={() => setComparison(null)}
              >
                {m.releases_label()}
              </Button>
              <div className="flex w-full items-center gap-2">
                <Select
                  className="min-w-0 flex-1"
                  aria-label={m.release_compare_before()}
                  size="small"
                  popupWidth="content"
                  disabled={comparing.busy}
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
                  disabled={comparing.busy}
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
                  comparing={comparing.busy}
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

function ReleaseItem({
  experiment,
  release,
  comparing,
  onCompare,
}: {
  experiment: string;
  release: ResultRelease;
  comparing: boolean;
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
          {release.createdBy ?? m.deleted_user()}
          {" · "}
          <Timestamp value={release.createdAt} />
        </Text>
      </div>
      {release.note ? (
        <Text size="xs" type="secondary" className="whitespace-pre-wrap">
          {release.note}
        </Text>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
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
        <Button
          size="small"
          type="text"
          disabled={comparing}
          onClick={onCompare}
        >
          {m.release_compare_current()}
          {of}
        </Button>
      </div>
    </Block>
  );
}
