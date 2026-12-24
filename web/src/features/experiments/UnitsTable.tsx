import { Link, useRouter } from "@tanstack/react-router";
import { Search, SearchX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  analysisFrame,
  denominatorDays,
} from "../../domain/experiments/analysis";
import {
  cultureEventExcludesFromAnalysis,
  latestCultureEvent,
  observationOrdinals,
} from "../../domain/experiments/culture-events";
import type {
  DesignObservation,
  ExperimentFrame,
  SheetRow,
  Unit,
  UnitPage,
} from "../../domain/experiments/read-model";
import {
  MAX_UNIT_QUERY_LENGTH,
  UNIT_PAGE_SIZES,
} from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { useDialog } from "../../ui/hooks/useDialog";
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
  TableSelectionCell,
  TableSelectionHead,
} from "../../ui/kit/Table";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { cultureEventLabel, dayClasses } from "./labels";
import { ObservationMenu } from "./ObservationMenu";
import { TreatmentName } from "./TreatmentName";
import { UnitBaselineValue } from "./UnitBaseline";
import { UnitDayCount } from "./UnitDayCount";
import {
  denominatorSetting,
  UnitDenominatorDialog,
} from "./UnitDenominatorDialog";
import { UnitSelectionBar } from "./UnitSelectionBar";
import type { UnitChoice } from "./unit-choice";
import { unitTableSearch } from "./unit-table";

const SEARCH_DEBOUNCE_MS = 200;

type UnitPageChange = ReturnType<typeof unitTableSearch>;

interface UnitNavState {
  treatment: string | null;
  query: string;
  page: number;
  pageSize: number;
}

function sameNav(a: UnitNavState, b: UnitNavState): boolean {
  return (
    a.treatment === b.treatment &&
    a.query === b.query &&
    a.page === b.page &&
    a.pageSize === b.pageSize
  );
}

export function UnitsTable({
  frame,
  units,
  onPage,
}: {
  frame: ExperimentFrame;
  units: UnitPage;
  onPage: (change: UnitPageChange, options?: { replace?: boolean }) => void;
}) {
  const router = useRouter();
  const { experiment, treatments, observations } = frame;
  const active = experiment.archivedAt === null;
  const ordinals = observationOrdinals(observations);
  const { treatment, rows } = units;
  const serverQuery = units.query ?? "";
  const [query, setQuery] = useState(serverQuery);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestServer = useRef<UnitNavState>({
    treatment,
    query: serverQuery,
    page: units.page,
    pageSize: units.pageSize,
  });
  const committed = useRef<UnitNavState>(latestServer.current);
  const ownCommits = useRef<UnitNavState[]>([]);
  const ownNavigating = useRef(false);
  const lastSeenHref = useRef<string | undefined>(undefined);
  const prevNav = useRef({
    experiment: experiment.id,
    ...latestServer.current,
  });
  const cancelPendingSearch = useCallback(() => {
    if (searchTimer.current !== null) {
      clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
  }, []);
  useEffect(() => {
    lastSeenHref.current = router.latestLocation?.href;
    const resetToServer = (restoreInput: boolean) => {
      cancelPendingSearch();
      ownCommits.current = [];
      committed.current = latestServer.current;
      if (restoreInput) {
        setQuery(latestServer.current.query);
      }
    };
    const unsubscribe = router.subscribe(
      "onBeforeNavigate",
      ({ hrefChanged, pathChanged, toLocation }) => {
        const nextHref = toLocation.href;
        const locationMoved =
          nextHref !== undefined
            ? nextHref !== lastSeenHref.current
            : hrefChanged;
        if (nextHref !== undefined) {
          lastSeenHref.current = nextHref;
        }
        if (!locationMoved || ownNavigating.current) return;
        const tab = (toLocation.search as { tab?: unknown } | undefined)?.tab;
        const stayingOnUnits =
          !pathChanged && (tab === undefined || tab === "units");
        resetToServer(stayingOnUnits);
      },
    );
    const onPopState = () => resetToServer(true);
    window.addEventListener("popstate", onPopState);
    return () => {
      unsubscribe();
      window.removeEventListener("popstate", onPopState);
      cancelPendingSearch();
    };
  }, [cancelPendingSearch, router]);

  // Reconcile incoming loader navigation: ignore echoes of our own in-flight commits so
  // newer keystrokes survive, and cancel pending local searches on external/history navigation.
  useEffect(() => {
    const current: UnitNavState = {
      treatment,
      query: serverQuery,
      page: units.page,
      pageSize: units.pageSize,
    };
    latestServer.current = current;
    const previous = prevNav.current;
    if (previous.experiment === experiment.id && sameNav(previous, current)) {
      return;
    }
    prevNav.current = { experiment: experiment.id, ...current };
    if (previous.experiment !== experiment.id) {
      cancelPendingSearch();
      ownCommits.current = [];
      committed.current = current;
      setQuery(serverQuery);
      return;
    }
    const matched = ownCommits.current.findIndex((entry) =>
      sameNav(entry, current),
    );
    if (matched !== -1) {
      ownCommits.current.splice(0, matched + 1);
      return;
    }
    cancelPendingSearch();
    ownCommits.current = [];
    committed.current = current;
    setQuery(serverQuery);
  }, [
    cancelPendingSearch,
    experiment.id,
    serverQuery,
    treatment,
    units.page,
    units.pageSize,
  ]);

  // Scope selection to the active experiment, filter, and page without remounting the search input.
  const selectionScope = `${experiment.id}:${treatment ?? ""}:${serverQuery}:${units.page}:${units.pageSize}`;
  const [selection, setSelection] = useState<{
    scope: string;
    ticked: ReadonlySet<string>;
    every: number | null;
  }>(() => ({
    scope: selectionScope,
    ticked: new Set(),
    every: null,
  }));
  if (selection.scope !== selectionScope) {
    setSelection({
      scope: selectionScope,
      ticked: new Set(),
      every: null,
    });
  }
  const ticked =
    selection.scope === selectionScope ? selection.ticked : new Set<string>();
  const every = selection.scope === selectionScope ? selection.every : null;

  const denominatorDialog = useDialog<{ row: SheetRow }>();
  const treatmentOf = new Map(treatments.map((item) => [item.id, item]));
  const totalUnits = treatments.reduce((sum, item) => sum + item.units, 0);
  const denominator = denominatorSetting(experiment.measurement, observations);
  // An initial count is known before anything is observed; a measured one is not.
  const denominatorColumn = !denominator
    ? null
    : experiment.measurement.baselineMode === "fixed_count"
      ? m.unit_initial_count()
      : observations.length > 0
        ? m.unit_baseline_column()
        : null;
  const onPageTicked = rows.filter((row) => ticked.has(row.unit.id));
  const wholePage = rows.length > 0 && onPageTicked.length === rows.length;
  const choice: UnitChoice =
    every === null
      ? { units: onPageTicked.map((row) => row.unit) }
      : { treatment, count: every };
  const tick = (ids: readonly string[], on: boolean) => {
    setSelection((previous) => {
      const next = new Set(
        previous.scope === selectionScope ? previous.ticked : [],
      );
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return { scope: selectionScope, ticked: next, every: null };
    });
  };
  const setEveryUnit = (count: number) => {
    setSelection((previous) => ({
      scope: selectionScope,
      ticked: previous.scope === selectionScope ? previous.ticked : new Set(),
      every: count,
    }));
  };
  const clear = () => {
    setSelection({ scope: selectionScope, ticked: new Set(), every: null });
  };
  const commitNav = (next: UnitNavState, options?: { replace?: boolean }) => {
    if (sameNav(next, committed.current)) return;
    committed.current = next;
    ownCommits.current.push(next);
    ownNavigating.current = true;
    try {
      onPage(unitTableSearch(next), options);
    } finally {
      ownNavigating.current = false;
    }
  };
  const commitQuery = (next: string) => {
    cancelPendingSearch();
    const bounded = next.slice(0, MAX_UNIT_QUERY_LENGTH);
    if (bounded !== query) setQuery(bounded);
    const trimmed = bounded.trim();
    if (trimmed === committed.current.query) return;
    commitNav(
      { ...committed.current, query: trimmed, page: 1 },
      { replace: true },
    );
  };
  const scheduleQuery = (next: string) => {
    const bounded = next.slice(0, MAX_UNIT_QUERY_LENGTH);
    setQuery(bounded);
    cancelPendingSearch();
    searchTimer.current = setTimeout(() => {
      searchTimer.current = null;
      const trimmed = bounded.trim();
      if (trimmed === committed.current.query) return;
      commitNav(
        { ...committed.current, query: trimmed, page: 1 },
        { replace: true },
      );
    }, SEARCH_DEBOUNCE_MS);
  };
  const hasFilters =
    serverQuery !== "" || query.trim() !== "" || treatment !== null;
  const clearFilters = () => {
    cancelPendingSearch();
    setQuery("");
    if (
      committed.current.query !== "" ||
      committed.current.treatment !== null ||
      serverQuery !== "" ||
      treatment !== null
    ) {
      commitNav(
        { ...committed.current, treatment: null, query: "", page: 1 },
        { replace: true },
      );
    }
  };
  const unitLink = (unit: Unit, observation?: string) => ({
    to: "/experiments/$experiment/$unit" as const,
    params: { experiment: experiment.id, unit: unit.id },
    search: {
      observation,
      treatment: treatment ?? undefined,
      size: units.pageSize,
    },
  });
  const colSpan =
    observations.length + (active ? 1 : 0) + 2 + (denominatorColumn ? 1 : 0);

  return (
    <>
      <Table
        aria-label={m.experiment_units_table_label({
          experiment: experiment.name,
        })}
        size="small"
        toolbar={
          totalUnits > 0 || hasFilters || treatments.length > 1 ? (
            <div className="flex w-full flex-wrap items-center gap-2">
              <Input
                aria-label={m.experiment_units_search()}
                className="min-w-44 flex-1 mobile:max-w-64"
                maxLength={MAX_UNIT_QUERY_LENGTH}
                placeholder={m.experiment_units_search()}
                prefix={<Icon icon={Search} size={14} />}
                size="small"
                type="search"
                value={query}
                onChange={(event) => scheduleQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    commitQuery(event.currentTarget.value);
                  }
                }}
              />
              {treatments.length > 1 ? (
                <Select
                  aria-label={m.treatment_label()}
                  allowClear
                  className="max-w-48"
                  popupWidth="content"
                  options={treatments.map((item) => ({
                    value: item.id,
                    label: <TreatmentName treatment={item} />,
                  }))}
                  placeholder={m.experiment_units_all_treatments()}
                  size="small"
                  value={treatment}
                  onChange={(value) => {
                    cancelPendingSearch();
                    const bounded = query.slice(0, MAX_UNIT_QUERY_LENGTH);
                    if (bounded !== query) setQuery(bounded);
                    commitNav({
                      ...committed.current,
                      treatment: value ?? null,
                      query: bounded.trim(),
                      page: 1,
                    });
                  }}
                />
              ) : null}
              {hasFilters ? (
                <Button type="text" size="small" onClick={clearFilters}>
                  {m.clear_filters()}
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
        footer={
          paginates({ ...units, pageSizes: UNIT_PAGE_SIZES }) ? (
            <Pagination
              current={units.page}
              pageSize={units.pageSize}
              total={units.total}
              pageSizes={UNIT_PAGE_SIZES}
              onChange={(page) => {
                cancelPendingSearch();
                setQuery(committed.current.query);
                commitNav({ ...committed.current, page });
              }}
              onPageSizeChange={(size) => {
                cancelPendingSearch();
                setQuery(committed.current.query);
                commitNav({ ...committed.current, page: 1, pageSize: size });
              }}
            />
          ) : undefined
        }
        empty={
          rows.length === 0 ? (
            serverQuery ? (
              <Empty
                icon={SearchX}
                title={m.experiment_units_no_matches()}
                action={
                  <Button size="small" onClick={clearFilters}>
                    {m.clear_filters()}
                  </Button>
                }
              />
            ) : treatment !== null ? (
              <Empty
                title={m.experiment_units_empty_treatment()}
                action={
                  <Button size="small" onClick={clearFilters}>
                    {m.clear_filters()}
                  </Button>
                }
              />
            ) : (
              <Empty title={m.experiment_units_empty()} />
            )
          ) : undefined
        }
      >
        <TableHeader>
          <tr>
            {active && (
              <TableSelectionHead
                fixed="start"
                checked={every !== null || wholePage}
                indeterminate={
                  every === null && onPageTicked.length > 0 && !wholePage
                }
                disabled={rows.length === 0}
                onChange={(on) =>
                  tick(
                    rows.map((row) => row.unit.id),
                    on,
                  )
                }
              />
            )}
            <TableHead fixed="start" className="min-w-28 whitespace-nowrap">
              {m.experiment_column_unit()}
            </TableHead>
            <TableHead className="min-w-36 max-w-48">
              {m.treatment_label()}
            </TableHead>
            {denominatorColumn ? (
              <TableHead className="w-24" numeric>
                {denominatorColumn}
              </TableHead>
            ) : null}
            {observations.map((observation) => (
              <TableHead key={observation.id} className="min-w-28" numeric>
                <ObservationMenu
                  readOnly={!active}
                  experiment={experiment}
                  observation={observation}
                  observations={observations}
                  treatments={treatments}
                  treatment={treatment}
                />
                <DayClasses observation={observation} experiment={experiment} />
              </TableHead>
            ))}
          </tr>
        </TableHeader>
        <TableBody>
          {active &&
          !serverQuery &&
          (every !== null || (wholePage && units.total > rows.length)) ? (
            <tr>
              <td
                colSpan={colSpan}
                className="border-b bg-primary-bg px-4 py-2"
              >
                <EveryUnitNotice
                  pageUnits={rows.length}
                  every={every}
                  total={units.total}
                  onEveryUnit={() => setEveryUnit(units.total)}
                  onClear={clear}
                />
              </td>
            </tr>
          ) : null}
          {rows.map((row) => {
            const { unit, cells } = row;
            const status = latestCultureEvent(unit.events, ordinals);
            const baseline = (
              <UnitBaselineValue
                compact
                baseline={row.baseline}
                observations={observations}
                onClick={
                  active && denominator?.unavailable === null
                    ? () => denominatorDialog.show("row", row)
                    : undefined
                }
              />
            );
            const owner = treatmentOf.get(unit.treatment);
            const selected = every !== null || ticked.has(unit.id);
            return (
              <TableRow
                key={unit.id}
                data-state={selected ? "selected" : undefined}
                clickable
              >
                {active && (
                  <TableSelectionCell
                    fixed="start"
                    aria-label={unit.code}
                    checked={selected}
                    onChange={(on) => tick([unit.id], on)}
                  />
                )}
                <TableCell
                  fixed="start"
                  cellSlot="title"
                  className="whitespace-nowrap"
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <OverflowTooltip title={unit.code}>
                      <TextLink
                        className="max-w-36 shrink-0 truncate whitespace-nowrap"
                        render={<Link {...unitLink(unit)} />}
                      >
                        {unit.code}
                      </TextLink>
                    </OverflowTooltip>
                    {status && (
                      <Tag
                        size="small"
                        color={
                          cultureEventExcludesFromAnalysis(status.type)
                            ? "warning"
                            : undefined
                        }
                        className="shrink-0"
                      >
                        {cultureEventLabel(status.type)}
                      </Tag>
                    )}
                  </span>
                </TableCell>
                <TableCell className="max-w-48">
                  {owner ? <TreatmentName treatment={owner} /> : null}
                </TableCell>
                {denominatorColumn ? (
                  <TableCell numeric>{baseline}</TableCell>
                ) : null}
                {cells.map((cell) => (
                  <TableCell key={cell.observation} numeric>
                    <UnitDayCount
                      modelId={frame.model.id}
                      observations={observations}
                      cell={cell}
                      link={(content) => (
                        <TextLink
                          className="inline-flex w-full items-center justify-end"
                          render={
                            <Link {...unitLink(unit, cell.observation)} />
                          }
                        >
                          {content}
                        </TextLink>
                      )}
                    />
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {active && denominatorDialog.last ? (
        <UnitDenominatorDialog
          experiment={experiment}
          choice={{ units: [denominatorDialog.last.value.unit] }}
          observations={observations}
          days={rowDenominators(denominatorDialog.last.value, frame)}
          open={denominatorDialog.open}
          onClose={denominatorDialog.close}
          onDone={denominatorDialog.close}
        />
      ) : null}
      {active && (
        <UnitSelectionBar
          experiment={experiment}
          choice={choice}
          treatments={treatments}
          observations={observations}
          onClear={clear}
        />
      )}
    </>
  );
}

function DayClasses({
  observation,
  experiment: { measurement, modelId },
}: {
  observation: DesignObservation;
  experiment: Pick<ExperimentFrame["experiment"], "measurement" | "modelId">;
}) {
  const classes = dayClasses(observation, measurement, modelId);
  return classes ? (
    <Text as="div" size="xs" type="tertiary">
      {classes}
    </Text>
  ) : null;
}

function rowDenominators(
  { unit, cells }: SheetRow,
  { experiment, observations }: ExperimentFrame,
) {
  return denominatorDays(
    unit.events,
    observations.map((observation, index) => ({
      observation,
      image: cells[index]!.image,
      manual: cells[index]!.manual,
    })),
    analysisFrame(experiment, observations),
  );
}

function EveryUnitNotice({
  pageUnits,
  every,
  total,
  onEveryUnit,
  onClear,
}: {
  pageUnits: number;
  every: number | null;
  total: number;
  onEveryUnit: () => void;
  onClear: () => void;
}) {
  return (
    <div className="sticky start-4 flex w-max items-center gap-2">
      <Text as="span" size="xs" type="secondary">
        {every === null
          ? m.experiment_selection_count({ count: pageUnits })
          : m.experiment_selection_all({ count: every })}
      </Text>
      <Button
        type="text"
        size="small"
        onClick={every === null ? onEveryUnit : onClear}
      >
        {every === null
          ? m.experiment_select_all_units({ count: total })
          : m.ui_selection_clear()}
      </Button>
    </div>
  );
}
