import { Link } from "@tanstack/react-router";
import { Search, SearchX } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ExperimentOverview } from "../../domain/experiments/read-model";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Day } from "../../ui/Day";
import { usePagedSearch } from "../../ui/hooks/usePagedSearch";
import { Empty } from "../../ui/kit/Empty";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination } from "../../ui/kit/Pagination";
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
import { TextLink } from "../../ui/kit/TextLink";
import { modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { bindingLabel, joinFacts } from "./copy";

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
  empty,
}: {
  experiments: ExperimentOverview[];
  empty: ReactNode;
}) {
  const [sort, setSort] = useState<"created" | "observed">("created");
  const models = new Map(
    experiments.map((item) => [item.model.id, modelName(item.model)]),
  );
  const sorted = [...experiments].sort(
    (a, b) =>
      (sort === "observed"
        ? (b.lastObservedOn ?? "").localeCompare(a.lastObservedOn ?? "")
        : 0) ||
      b.experiment.createdAt.localeCompare(a.experiment.createdAt) ||
      a.experiment.id.localeCompare(b.experiment.id),
  );
  const { query, setQuery, matches, shown, pagination, filter, setFilter } =
    usePagedSearch<ExperimentOverview, string | null>(sorted, {
      text: experimentSearchText,
      initialFilter: null,
      accepts: (item, model) => !model || item.model.id === model,
    });

  return (
    <Table
      aria-label={m.experiments_label()}
      narrow="cards"
      toolbar={
        experiments.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={m.experiments_search()}
              className="w-48"
              placeholder={m.experiments_search()}
              prefix={<Icon icon={Search} size={14} />}
              size="small"
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
            <Select
              aria-label={m.model_label()}
              placeholder={m.exp_all_models()}
              size="small"
              allowClear
              value={filter}
              options={[...models].map(([value, label]) => ({ value, label }))}
              onChange={setFilter}
            />
            <Select
              aria-label={m.exp_sort()}
              size="small"
              value={sort}
              options={[
                { value: "created", label: m.exp_sort_created() },
                {
                  value: "observed",
                  label: m.experiment_column_last_observed(),
                },
              ]}
              onChange={setSort}
            />
          </div>
        ) : undefined
      }
      footer={pagination ? <Pagination {...pagination} /> : undefined}
      empty={
        experiments.length === 0 ? (
          empty
        ) : matches.length === 0 ? (
          <Empty
            icon={SearchX}
            title={m.experiments_no_matches()}
            description={m.experiments_no_matches_description()}
          />
        ) : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableHead>{m.experiment_column_experiment()}</TableHead>
          <TableHead>{m.model_label()}</TableHead>
          <TableHead>{m.experiment_column_material()}</TableHead>
          <TableHead>{m.base_medium_label()}</TableHead>
          <TableHead>{m.inoculated_label()}</TableHead>
          <TableHead className="w-20" numeric>
            {m.treatments_label()}
          </TableHead>
          <TableHead className="w-24" numeric>
            {m.units_label()}
          </TableHead>
          <TableHead className="w-24" numeric>
            {m.experiment_column_observations()}
          </TableHead>
          <TableHead>{m.experiment_column_last_observed()}</TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {shown.map(
          ({
            model,
            effectiveVersionId,
            experiment,
            treatments,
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
            return (
              <TableRow key={experiment.id} clickable>
                <TableCell cellSlot="title">
                  <span className="inline-flex max-w-full items-center gap-2">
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
                    {experiment.archivedAt === null && pendingAiImages > 0 && (
                      <Tag size="small" color="warning">
                        {m.model_pending_images({ count: pendingAiImages })}
                      </Tag>
                    )}
                  </span>
                </TableCell>
                <TableCell cellLabel={m.model_label()}>
                  {joinFacts([
                    modelName(model),
                    bindingLabel(
                      experiment.pinnedVersionId,
                      effectiveVersionId,
                    ),
                  ])}
                </TableCell>
                <TableCell cellLabel={m.experiment_column_material()}>
                  {material || <Absent />}
                </TableCell>
                <TableCell cellLabel={m.base_medium_label()}>
                  {experiment.baseMedium || <Absent />}
                </TableCell>
                <TableCell
                  cellLabel={m.inoculated_label()}
                  className="whitespace-nowrap"
                >
                  <Day value={experiment.inoculatedOn} />
                </TableCell>
                <TableCell cellLabel={m.treatments_label()} numeric>
                  {formatCount(treatments)}
                </TableCell>
                <TableCell cellLabel={m.units_label()} numeric>
                  {formatCount(units)}
                </TableCell>
                <TableCell
                  cellLabel={m.experiment_column_observations()}
                  numeric
                >
                  {formatCount(observations)}
                </TableCell>
                <TableCell
                  cellLabel={m.experiment_column_last_observed()}
                  className="whitespace-nowrap"
                >
                  {lastObservedOn ? <Day value={lastObservedOn} /> : <Absent />}
                </TableCell>
              </TableRow>
            );
          },
        )}
      </TableBody>
    </Table>
  );
}
