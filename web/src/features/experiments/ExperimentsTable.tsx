import { Link } from "@tanstack/react-router";
import { ArrowUpDown, Pin, Search, SearchX } from "lucide-react";
import type { ReactNode } from "react";

import type { ExperimentOverview } from "../../domain/experiments/read-model";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Day } from "../../ui/Day";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination, paginates } from "../../ui/kit/Pagination";
import { Select } from "../../ui/kit/Select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip, Tooltip } from "../../ui/kit/Tooltip";
import { modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { bindingLabel, joinFacts } from "./copy";

export type ExperimentSort = "created" | "observed";

export interface ExperimentTableSearch {
  query: string;
  model: string | null;
  sort: ExperimentSort;
  page: number;
}

const PAGE_SIZE = 20;

export function experimentSearchText({
  experiment,
  model,
}: ExperimentOverview): string {
  return [
    experiment.name,
    model.name,
    modelName(model),
    experiment.notes,
    experiment.plantMaterial,
    experiment.explantType,
    experiment.baseMedium,
  ].join("\n");
}

export function ExperimentsTable({
  experiments,
  search,
  onSearchChange,
  empty,
}: {
  experiments: ExperimentOverview[];
  search: ExperimentTableSearch;
  onSearchChange: (
    patch: Partial<ExperimentTableSearch>,
    options?: { push?: boolean },
  ) => void;
  empty: ReactNode;
}) {
  const { query, model: modelFilter, sort, page } = search;
  const models = new Map(
    experiments.map((item) => [item.model.id, modelName(item.model)]),
  );
  const activeModel =
    modelFilter && models.has(modelFilter) ? modelFilter : null;
  const sorted = [...experiments].sort(
    (a, b) =>
      (sort === "observed"
        ? (b.lastObservedOn ?? "").localeCompare(a.lastObservedOn ?? "")
        : 0) ||
      b.experiment.createdAt.localeCompare(a.experiment.createdAt) ||
      a.experiment.id.localeCompare(b.experiment.id),
  );
  const needle = query.trim().toLowerCase();
  const matches = sorted.filter(
    (item) =>
      experimentSearchText(item).toLowerCase().includes(needle) &&
      (!activeModel || item.model.id === activeModel),
  );
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = matches.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const hasFilters = query.trim() !== "" || activeModel !== null;
  const clearFilters = () =>
    onSearchChange({ query: "", model: null, page: 1 });

  return (
    <Table
      aria-label={m.experiments_label()}
      narrow="cards"
      toolbar={
        experiments.length > 0 ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <Input
              aria-label={m.experiments_search()}
              className="min-w-44 flex-1 mobile:max-w-72"
              placeholder={m.experiments_search()}
              prefix={<Icon icon={Search} size={14} />}
              size="small"
              type="search"
              value={query}
              onChange={(event) => {
                onSearchChange({ query: event.target.value, page: 1 });
              }}
            />
            {models.size > 1 || activeModel !== null ? (
              <Select
                aria-label={m.model_label()}
                className="max-w-48"
                placeholder={m.exp_all_models()}
                popupWidth="content"
                size="small"
                allowClear
                value={activeModel}
                options={[...models].map(([value, label]) => ({
                  value,
                  label,
                }))}
                onChange={(next) => onSearchChange({ model: next, page: 1 })}
              />
            ) : null}
            {hasFilters ? (
              <Button type="text" size="small" onClick={clearFilters}>
                {m.clear_filters()}
              </Button>
            ) : null}
            <div className="flex items-center gap-2 mobile:ms-auto">
              <Text
                as="span"
                size="xs"
                type="tertiary"
                className="inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Icon icon={ArrowUpDown} size={14} />
                <span className="max-mobile:hidden">{m.exp_sort_prefix()}</span>
              </Text>
              <Select<ExperimentSort>
                aria-label={m.exp_sort()}
                popupWidth="content"
                size="small"
                value={sort}
                options={[
                  { value: "created", label: m.exp_sort_created() },
                  {
                    value: "observed",
                    label: m.experiment_column_last_observed(),
                  },
                ]}
                onChange={(next) => onSearchChange({ sort: next, page: 1 })}
              />
            </div>
          </div>
        ) : undefined
      }
      footer={
        paginates({ pageSize: PAGE_SIZE, total: matches.length }) ? (
          <Pagination
            current={current}
            pageSize={PAGE_SIZE}
            total={matches.length}
            onChange={(next) => onSearchChange({ page: next }, { push: true })}
          />
        ) : undefined
      }
      empty={
        experiments.length === 0 ? (
          empty
        ) : matches.length === 0 ? (
          <Empty
            icon={SearchX}
            title={m.experiments_no_matches()}
            description={m.experiments_no_matches_description()}
            action={
              hasFilters ? (
                <Button size="small" onClick={clearFilters}>
                  {m.clear_filters()}
                </Button>
              ) : undefined
            }
          />
        ) : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableHead className="min-w-52">
            {m.experiment_column_experiment()}
          </TableHead>
          <TableHead className="min-w-36">{m.model_label()}</TableHead>
          <TableHead className="w-24" numeric>
            {m.units_label()}
          </TableHead>
          <TableHead className="w-28" numeric>
            {m.observation_list_label()}
          </TableHead>
          <TableHead className="w-36" numeric>
            {m.experiment_column_last_observed()}
          </TableHead>
          <TableHead className="w-36" numeric>
            {m.inoculated_label()}
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {shown.map(
          ({
            model,
            effectiveVersionId,
            experiment,
            units,
            observations,
            lastObservedOn,
            pendingAiImages,
          }) => {
            const material = joinFacts(
              [experiment.plantMaterial, experiment.explantType].filter(
                Boolean,
              ),
            );
            const label = modelName(model);
            const isPinned = experiment.pinnedVersionId !== null;
            return (
              <TableRow key={experiment.id} clickable>
                <TableCell cellSlot="title">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <OverflowTooltip title={experiment.name}>
                        <TextLink
                          className="min-w-0 truncate"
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
                      {experiment.archivedAt === null &&
                        pendingAiImages > 0 && (
                          <Tag
                            size="small"
                            color="warning"
                            className="shrink-0"
                          >
                            {m.model_pending_images({
                              count: pendingAiImages,
                            })}
                          </Tag>
                        )}
                    </div>
                    {material ? (
                      <OverflowTooltip title={material}>
                        <Text
                          size="xs"
                          type="tertiary"
                          weight="regular"
                          className="truncate"
                        >
                          {material}
                        </Text>
                      </OverflowTooltip>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell
                  cellLabel={m.model_label()}
                  className="whitespace-nowrap"
                >
                  <span className="inline-flex max-w-full items-center gap-2">
                    <OverflowTooltip title={label}>
                      <span className="max-w-44 truncate">{label}</span>
                    </OverflowTooltip>
                    {effectiveVersionId === null ? (
                      <Tag size="small" color="warning" className="shrink-0">
                        {m.exp_no_version()}
                      </Tag>
                    ) : isPinned ? (
                      <Tooltip
                        title={bindingLabel(
                          experiment.pinnedVersionId,
                          effectiveVersionId,
                        )}
                      >
                        <Text
                          as="span"
                          size="xs"
                          type="tertiary"
                          className="inline-flex shrink-0 items-center gap-1"
                        >
                          <Icon icon={Pin} size={12} />
                          {m.exp_pinned_short()}
                        </Text>
                      </Tooltip>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell cellLabel={m.units_label()} numeric>
                  {formatCount(units)}
                </TableCell>
                <TableCell cellLabel={m.observation_list_label()} numeric>
                  {formatCount(observations)}
                </TableCell>
                <TableCell
                  cellLabel={m.experiment_column_last_observed()}
                  className="whitespace-nowrap"
                  numeric
                >
                  {lastObservedOn ? <Day value={lastObservedOn} /> : <Absent />}
                </TableCell>
                <TableCell
                  cellLabel={m.inoculated_label()}
                  className="whitespace-nowrap"
                  numeric
                >
                  <Day value={experiment.inoculatedOn} />
                </TableCell>
              </TableRow>
            );
          },
        )}
      </TableBody>
    </Table>
  );
}
