import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { Beaker, Download, Images, Network, Tags, Upload } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import {
  type SampleFilters,
  sampleFiltersSchema,
} from "../../domain/corpus/filters";
import { MODEL_TABS, type ModelDetail } from "../../domain/models/read-model";
import { AddSamplesDialog } from "../../features/corpus/AddSamplesDialog";
import { CorpusTable } from "../../features/corpus/CorpusTable";
import { ManageTagsDialog } from "../../features/corpus/ManageTagsDialog";
import { SampleSourcesDialog } from "../../features/corpus/SampleSourcesDialog";
import { bindingLabel } from "../../features/experiments/copy";
import { modelCrumbs } from "../../features/models/crumbs";
import { ImportModelDialog } from "../../features/models/ImportModelDialog";
import { versionSourceLabel } from "../../features/models/labels";
import { ModelMenu } from "../../features/models/ModelMenu";
import { ModelReview } from "../../features/models/ModelReview";
import { useModelProgress } from "../../features/models/model-progress";
import { TrainingRunsTable } from "../../features/models/TrainingRunsTable";
import { VersionDialog } from "../../features/models/VersionDialog";
import { VersionsTable } from "../../features/models/VersionsTable";
import { TrainButton } from "../../features/training/TrainButton";
import { TrainDialog } from "../../features/training/TrainDialog";
import { getModelDetail, getVersionComparison } from "../../functions/models";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { documentTitle } from "../../ui/documentTitle";
import { IdentifierName } from "../../ui/IdentifierName";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import {
  PageHeaderSkeleton,
  TableSkeleton,
  TabsSkeleton,
} from "../../ui/kit/PageSkeleton";
import { StatisticHero } from "../../ui/kit/Statistic";
import { Status } from "../../ui/kit/Status";
import { SummaryCardStats } from "../../ui/kit/SummaryCard";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Tabs } from "../../ui/kit/Tabs";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { formatList } from "../../ui/lists";
import { Metric } from "../../ui/Metric";
import { classLabel, modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import {
  Page,
  PageColumnSkeleton,
  PageSection,
  PageSectionSkeleton,
} from "../../ui/Page";
import { Timestamp } from "../../ui/Timestamp";

const modelSearchSchema = z.object({
  ...sampleFiltersSchema.shape,
  tab: z.enum(MODEL_TABS).optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
  sources: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/_workbench/models/$model")({
  validateSearch: modelSearchSchema,
  loaderDeps: ({ search }) => ({
    task: search.tab === "review" ? search.task : undefined,
    version: search.version,
    tab: search.tab ?? "versions",
  }),
  loader: async ({ params, deps }) => {
    const overview = await getModelDetail({
      data: { model: params.model, tab: deps.tab, task: deps.task },
    });
    if (!overview) throw notFound();
    const candidate =
      overview.tab === "versions" &&
      overview.versions.find(
        ({ version, current }) =>
          version.id === deps.version && version.artifact && !current,
      );
    const comparison = candidate
      ? await getVersionComparison({
          data: { model: params.model, version: candidate.version.id },
        })
      : null;
    return { ...overview, comparison };
  },
  staticData: {
    crumbs: ({ loaderData }) => modelCrumbs((loaderData as ModelDetail).model),
  },
  head: ({ loaderData }) => ({
    meta: [{ title: documentTitle(loaderData && modelName(loaderData.model)) }],
  }),
  pendingComponent: () => (
    <PageColumnSkeleton>
      <PageHeaderSkeleton icon meta />
      <TabsSkeleton tabs={4} />
      <PageSectionSkeleton>
        <TableSkeleton rows={3} />
      </PageSectionSkeleton>
      <PageSectionSkeleton>
        <TableSkeleton rows={3} />
      </PageSectionSkeleton>
    </PageColumnSkeleton>
  ),
  component: ModelPage,
});

function ModelPage() {
  const detail = Route.useLoaderData();
  const { model, records, tab, comparison } = detail;
  useModelProgress(detail, comparison);
  const {
    version: selectedVersion,
    sources: managingSources = false,
    tag: requestedTag,
    split,
    filter,
    q,
  } = Route.useSearch();
  const selectedTag =
    detail.tab === "samples" || detail.tab === "versions"
      ? detail.tags.find((t) => t.id === requestedTag)
      : undefined;
  const tag = selectedTag?.id;
  const navigate = Route.useNavigate();
  const [dialog, setDialog] = useState<
    "import" | "train" | "samples" | "tags" | null
  >(null);
  const close = () => setDialog(null);
  const versions = detail.tab === "versions" ? detail.versions : [];
  const compared = versions.find(
    ({ version, current }) => version.id === selectedVersion && !current,
  );

  const current = versions.find((v) => v.current)?.version;
  const isColdStart =
    detail.tab === "versions" &&
    !current &&
    versions.length === 0 &&
    detail.runs.length === 0;
  const filters = { tag, split, filter, q };
  const setFilters = (change: SampleFilters) =>
    void navigate({
      search: (previous) => ({ ...previous, tab: "samples", ...change }),
      replace: true,
      resetScroll: false,
    });
  const manageSources = (open: boolean) =>
    void navigate({
      search: (previous) => ({ ...previous, sources: open || undefined }),
      replace: true,
      resetScroll: false,
    });
  const syncing =
    detail.tab === "samples"
      ? detail.sources.filter(({ enabled }) => enabled).length
      : 0;
  return (
    <Page
      title={modelName(model)}
      icon={Network}
      meta={[
        formatList(model.classes.map((name) => classLabel(name, model.id))),
      ]}
      actions={<ModelMenu model={model} records={records} />}
    >
      <Tabs
        aria-label={m.model_sections()}
        activeKey={tab}
        items={[
          { key: "versions", label: m.corpus_versions_tab() },
          {
            key: "review",
            label: (
              <>
                {m.model_review_tab()}
                {detail.aiReview.pendingImages > 0 ? (
                  <Tag size="small" color="warning">
                    {formatCount(detail.aiReview.pendingImages)}
                  </Tag>
                ) : null}
              </>
            ),
          },
          { key: "samples", label: m.corpus_samples_tab() },
          { key: "experiments", label: m.experiments_label() },
        ]}
        onChange={(tab) =>
          void navigate({ search: { tab, ...(tab === "samples" && { tag }) } })
        }
      />
      {tab === "review" && (
        <ModelReview
          {...detail}
          onCloseTask={() =>
            void navigate({
              search: { tab: "review" },
              replace: true,
              resetScroll: false,
            })
          }
        />
      )}
      {tab === "versions" && (
        <>
          <ImportModelDialog
            model={model}
            open={dialog === "import"}
            onClose={close}
          />
          {isColdStart ? (
            <EmptyPlace variant="outlined">
              <Empty
                icon={Network}
                title={m.versions_empty()}
                description={m.model_cold_start()}
                action={
                  <Flexbox
                    horizontal
                    align="center"
                    justify="center"
                    gap={8}
                    wrap="wrap"
                  >
                    {detail.confirmedTrain > 0 && detail.validation > 0 ? (
                      <TrainButton
                        confirmedTrain={detail.confirmedTrain}
                        validation={detail.validation}
                        training={detail.training}
                        onClick={() => setDialog("train")}
                      />
                    ) : (
                      <Button
                        type="primary"
                        icon={Images}
                        render={
                          <Link
                            to="/models/$model"
                            params={{ model: model.id }}
                            search={{ tab: "samples" }}
                          />
                        }
                      >
                        {m.corpus_samples_tab()}
                      </Button>
                    )}
                    <Button icon={Upload} onClick={() => setDialog("import")}>
                      {m.version_import_action()}
                    </Button>
                  </Flexbox>
                }
              />
            </EmptyPlace>
          ) : (
            <>
              {current ? (
                <Block variant="outlined" padding={16}>
                  <Flexbox
                    horizontal
                    align="center"
                    justify="space-between"
                    gap={16}
                    wrap="wrap"
                  >
                    <Flexbox gap={8}>
                      <Flexbox horizontal align="center" gap={8} wrap="wrap">
                        <Status tone="success">{m.versions_current()}</Status>
                        <Text weight="semibold">
                          <Timestamp value={current.createdAt} />
                        </Text>
                        <Text as="span" size="xs" type="tertiary">
                          <IdentifierName id={current.id} />
                        </Text>
                      </Flexbox>
                      <Flexbox horizontal align="center" gap={8} wrap="wrap">
                        {current.artifact?.validation.map50To95 != null ? (
                          <>
                            <Text as="span" size="xs" type="secondary">
                              {m.metric_map50_95()}{" "}
                              <Text as="span" weight="medium">
                                <Metric
                                  value={current.artifact.validation.map50To95}
                                />
                              </Text>
                            </Text>
                            <Text
                              as="span"
                              size="xs"
                              type="quaternary"
                              aria-hidden
                            >
                              ·
                            </Text>
                          </>
                        ) : null}
                        <Text as="span" size="xs" type="secondary">
                          {versionSourceLabel(current.source)}
                        </Text>
                        <Text as="span" size="xs" type="quaternary" aria-hidden>
                          ·
                        </Text>
                        <Text as="span" size="xs" type="secondary">
                          {m.corpus_linked_count({
                            count: detail.activeExperimentsCount,
                          })}
                        </Text>
                      </Flexbox>
                    </Flexbox>
                    <TrainButton
                      confirmedTrain={detail.confirmedTrain}
                      validation={detail.validation}
                      training={detail.training}
                      onClick={() => setDialog("train")}
                    />
                  </Flexbox>
                </Block>
              ) : (
                <Alert
                  type="info"
                  title={m.exp_no_version()}
                  description={
                    detail.training.active ? undefined : m.model_cold_start()
                  }
                />
              )}
              <PageSection
                title={m.model_versions()}
                extra={
                  <Button icon={Upload} onClick={() => setDialog("import")}>
                    {m.version_import_action()}
                  </Button>
                }
              >
                <VersionsTable versions={versions} />
              </PageSection>
              <PageSection
                title={m.training_runs_title()}
                extra={
                  !current ? (
                    <TrainButton
                      confirmedTrain={detail.confirmedTrain}
                      validation={detail.validation}
                      training={detail.training}
                      onClick={() => setDialog("train")}
                    />
                  ) : undefined
                }
              >
                <TrainingRunsTable
                  runs={detail.runs}
                  versions={versions}
                  training={detail.training}
                />
              </PageSection>
            </>
          )}
        </>
      )}
      {tab === "samples" && (
        <>
          <StatisticHero
            title={m.corpus_hero_reviewed()}
            value={formatCount(detail.confirmed)}
            facts={[
              m.corpus_hero_images({ count: records.samples }),
              detail.reviewedSinceLastRun > 0
                ? m.corpus_new_count({ count: detail.reviewedSinceLastRun })
                : null,
              syncing > 0
                ? m.corpus_syncing_experiments({ count: syncing })
                : null,
            ]}
            aside={
              <SummaryCardStats
                items={[
                  {
                    label: m.image_split_train(),
                    value: formatCount(detail.confirmedTrain),
                  },
                  {
                    label: m.image_split_val(),
                    value: formatCount(detail.validation),
                  },
                ]}
              />
            }
          />
          <PageSection
            title={m.corpus_samples()}
            extra={
              <Flexbox horizontal gap={8} wrap="wrap">
                <Button
                  type="primary"
                  icon={Upload}
                  onClick={() => setDialog("samples")}
                >
                  {m.corpus_add_samples()}
                </Button>
                <PageMenu
                  label={m.item_actions({ name: m.corpus_samples() })}
                  items={[
                    {
                      key: "archive",
                      icon: Download,
                      label: selectedTag
                        ? m.corpus_export_tag({ tag: selectedTag.name })
                        : m.corpus_export(),
                      href: `/models/${encodeURIComponent(model.id)}/archive${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`,
                    },
                    {
                      key: "tags",
                      icon: Tags,
                      label: m.corpus_manage_tags(),
                      onClick: () => setDialog("tags"),
                    },
                    {
                      key: "sources",
                      icon: Beaker,
                      label: m.corpus_manage_sources(),
                      onClick: () => manageSources(true),
                    },
                  ]}
                />
              </Flexbox>
            }
          >
            <CorpusTable
              model={model}
              tags={detail.tags}
              filters={filters}
              setFilters={setFilters}
              images={detail.samples}
              empty={<Empty icon={Images} title={m.corpus_empty_images()} />}
            />
          </PageSection>
        </>
      )}
      {tab === "experiments" && (
        <PageSection title={m.exp_linked()}>
          <Table
            aria-label={m.exp_linked()}
            size="small"
            narrow="cards"
            empty={
              detail.experiments.length === 0 ? (
                <Empty
                  icon={Beaker}
                  title={m.exp_none_linked()}
                  action={
                    <Button render={<Link to="/experiments" />}>
                      {m.experiments_label()}
                    </Button>
                  }
                />
              ) : undefined
            }
          >
            <TableHeader>
              <tr>
                <TableHead>{m.experiment_column_experiment()}</TableHead>
                <TableHead>{m.exp_version_column()}</TableHead>
                <TableHead className="w-28">{m.status_label()}</TableHead>
                <TableHead className="w-24" numeric>
                  {m.units_label()}
                </TableHead>
                <TableHead className="w-24" numeric>
                  {m.experiment_column_observations()}
                </TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {detail.experiments.map((experiment) => (
                <TableRow key={experiment.id} clickable>
                  <TableCell cellSlot="title">
                    <OverflowTooltip title={experiment.name}>
                      <TextLink
                        className="block max-w-80 truncate"
                        render={
                          <Link
                            to="/experiments/$experiment"
                            params={{ experiment: experiment.id }}
                          />
                        }
                      >
                        {experiment.name}
                      </TextLink>
                    </OverflowTooltip>
                  </TableCell>
                  <TableCell cellLabel={m.exp_version_column()}>
                    {bindingLabel(
                      experiment.pinnedVersionId,
                      experiment.effectiveVersionId,
                    )}
                  </TableCell>
                  <TableCell cellLabel={m.status_label()}>
                    <Status
                      tone={experiment.archivedAt ? "neutral" : "success"}
                    >
                      {experiment.archivedAt
                        ? m.exp_archived()
                        : m.exp_active()}
                    </Status>
                  </TableCell>
                  <TableCell cellLabel={m.units_label()} numeric>
                    {formatCount(experiment.units)}
                  </TableCell>
                  <TableCell
                    cellLabel={m.experiment_column_observations()}
                    numeric
                  >
                    {formatCount(experiment.observations)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </PageSection>
      )}
      <VersionDialog
        model={model}
        version={compared?.version ?? null}
        trainingRunId={compared?.trainingRunId ?? null}
        comparison={comparison}
        onClose={() =>
          void navigate({
            search: { tab, ...(tab === "samples" && { tag }) },
            replace: true,
            resetScroll: false,
          })
        }
      />

      {tab === "samples" && (
        <ManageTagsDialog
          model={model.id}
          tags={detail.tags.map((tag) => ({
            ...tag,
            count: detail.samples.filter((sample) =>
              sample.tags.includes(tag.id),
            ).length,
          }))}
          open={dialog === "tags"}
          onClose={close}
        />
      )}
      {tab === "samples" && (
        <SampleSourcesDialog
          model={model.id}
          sources={detail.sources}
          open={managingSources}
          onClose={() => manageSources(false)}
        />
      )}
      {tab === "samples" && (
        <AddSamplesDialog
          open={dialog === "samples"}
          model={model.id}
          name={modelName(model)}
          tags={detail.tags}
          experiments={detail.experiments}
          onClose={close}
        />
      )}
      {tab === "versions" && (
        <TrainDialog
          set={{
            model: model.id,
            tags: detail.tags,
            training: detail.training,
            confirmedTrain: detail.confirmedTrain,
            validation: detail.validation,
            medianFrameLongEdge: detail.medianFrameLongEdge,
          }}
          open={dialog === "train"}
          onClose={close}
        />
      )}
    </Page>
  );
}
