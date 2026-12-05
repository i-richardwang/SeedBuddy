import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { Beaker, Download, Images, Network, Tags, Upload } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import {
  type SampleFilters,
  sampleFiltersSchema,
} from "../../domain/corpus/filters";
import { identifierLabel } from "../../domain/identifiers/schema";
import { MODEL_TABS, type ModelDetail } from "../../domain/models/read-model";
import {
  DEFAULT_TRAINING_PRESET_ID,
  TRAINING_PRESETS,
} from "../../domain/training/recipes";
import { AddSamplesDialog } from "../../features/corpus/AddSamplesDialog";
import { CorpusTable } from "../../features/corpus/CorpusTable";
import { ManageTagsDialog } from "../../features/corpus/ManageTagsDialog";
import { bindingLabel } from "../../features/experiments/copy";
import { modelCrumbs } from "../../features/models/crumbs";
import { ImportModelDialog } from "../../features/models/ImportModelDialog";
import { versionSourceLabel } from "../../features/models/labels";
import { ModelMenu } from "../../features/models/ModelMenu";
import { ModelReview } from "../../features/models/ModelReview";
import { TrainingRunsTable } from "../../features/models/TrainingRunsTable";
import { VersionDialog } from "../../features/models/VersionDialog";
import { VersionsTable } from "../../features/models/VersionsTable";
import { TrainButton } from "../../features/training/TrainButton";
import { TrainDialog } from "../../features/training/TrainDialog";
import { getModelDetail, getVersionComparison } from "../../functions/models";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { documentTitle } from "../../ui/documentTitle";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { PageHeaderSkeleton, TableSkeleton } from "../../ui/kit/PageSkeleton";
import { StatisticHero } from "../../ui/kit/Statistic";
import { Status } from "../../ui/kit/Status";
import { CardGridSkeleton } from "../../ui/kit/SummaryCard";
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
import { TextLink } from "../../ui/kit/TextLink";
import { formatList } from "../../ui/lists";
import { classLabel, modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import {
  Page,
  PageColumnSkeleton,
  PageSection,
  PageSectionSkeleton,
} from "../../ui/Page";

const modelSearchSchema = z.object({
  ...sampleFiltersSchema.shape,
  tab: z.enum(MODEL_TABS).optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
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
      <PageSectionSkeleton>
        <TableSkeleton rows={2} />
      </PageSectionSkeleton>
      <PageSectionSkeleton>
        <CardGridSkeleton cards={1} />
      </PageSectionSkeleton>
      <PageSectionSkeleton>
        <TableSkeleton rows={2} />
      </PageSectionSkeleton>
    </PageColumnSkeleton>
  ),
  component: ModelPage,
});

function ModelPage() {
  const detail = Route.useLoaderData();
  const { model, records, tab, comparison } = detail;
  const {
    version: selectedVersion,
    tag: requestedTag,
    split,
    filter,
    q,
  } = Route.useSearch();
  const tag =
    detail.tab === "samples" || detail.tab === "versions"
      ? detail.tags.find((t) => t.id === requestedTag)?.id
      : undefined;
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
  const filters = { tag, split, filter, q };
  const setFilters = (change: SampleFilters) =>
    void navigate({
      search: (previous) => ({ ...previous, tab: "samples", ...change }),
      replace: true,
      resetScroll: false,
    });
  return (
    <Page
      title={modelName(model)}
      icon={Network}
      meta={[
        model.id,
        formatList(model.classes.map((name) => classLabel(name, model.id))),
      ]}
      actions={<ModelMenu model={model} records={records} />}
    >
      <Tabs
        activeKey={tab}
        items={[
          { key: "versions", label: m.corpus_versions_tab() },
          {
            key: "review",
            label: (
              <>
                {m.model_review_tab()}{" "}
                {detail.aiReview.pendingImages > 0 && (
                  <Tag size="small" color="warning">
                    {formatCount(detail.aiReview.pendingImages)}
                  </Tag>
                )}
              </>
            ),
          },
          { key: "samples", label: m.corpus_samples_tab() },
          { key: "experiments", label: m.exp_linked() },
        ]}
        onChange={(tab) =>
          void navigate({ search: { tab, ...(tab === "samples" && { tag }) } })
        }
      />
      {tab === "review" && <ModelReview {...detail} />}
      {tab === "versions" && (
        <>
          <StatisticHero
            title={m.versions_current()}
            value={current ? identifierLabel(current.id) : m.exp_no_version()}
            facts={[
              current ? versionSourceLabel(current.source) : null,
              m.corpus_linked_count({ count: detail.activeExperimentsCount }),
            ]}
            aside={
              <TrainButton
                confirmedTrain={detail.confirmedTrain}
                validation={detail.validation}
                training={detail.training}
                onClick={() => setDialog("train")}
              />
            }
          />

          {!current && (
            <Alert
              type="info"
              title={m.model_cold_start()}
              action={
                <Button
                  size="small"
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
              }
            />
          )}
          {dialog === "import" && (
            <ImportModelDialog model={model} onClose={close} />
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
          <PageSection title={m.training_runs_title()}>
            <TrainingRunsTable
              runs={detail.runs}
              versions={versions}
              training={detail.training}
            />
          </PageSection>
        </>
      )}
      {tab === "samples" && (
        <>
          <StatisticHero
            title={m.corpus_hero_reviewed()}
            value={formatCount(detail.confirmed)}
            facts={[
              m.corpus_train_count({
                count: detail.confirmedTrain,
              }),
              m.corpus_validation_count({ count: detail.validation }),
              m.corpus_new_count({ count: detail.reviewedSinceLastRun }),
              m.corpus_hero_images({ count: records.samples }),
            ]}
          />
          <PageSection
            title={m.corpus_samples()}
            extra={
              <Flexbox horizontal gap={6} wrap="wrap">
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
                      label: tag
                        ? m.corpus_export_tag({
                            tag:
                              detail.tags.find((item) => item.id === tag)
                                ?.name ?? tag,
                          })
                        : m.corpus_export(),
                      href: `/models/${encodeURIComponent(model.id)}/archive${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`,
                    },
                    {
                      key: "tags",
                      icon: Tags,
                      label: m.corpus_manage_tags(),
                      onClick: () => setDialog("tags"),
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
              hasCurrentVersion={detail.currentVersionId !== null}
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
                <Empty icon={Beaker} title={m.exp_none_linked()} />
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

      {tab === "samples" && dialog === "tags" && (
        <ManageTagsDialog
          model={model.id}
          tags={detail.tags.map((tag) => ({
            ...tag,
            count: detail.samples.filter((sample) =>
              sample.tags.includes(tag.id),
            ).length,
          }))}
          onClose={close}
        />
      )}
      {tab === "samples" && dialog === "samples" && (
        <AddSamplesDialog
          open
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
            trainingPresets: TRAINING_PRESETS,
            defaultTrainingPresetId: DEFAULT_TRAINING_PRESET_ID,
          }}
          open={dialog === "train"}
          onClose={close}
        />
      )}
    </Page>
  );
}
