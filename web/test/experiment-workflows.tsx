import assert from "node:assert/strict";

import { mock } from "bun:test";
import { Plus } from "lucide-react";
import {
  act,
  cloneElement,
  type ReactElement,
  type ReactNode,
  useState,
} from "react";

import { rateKind } from "../src/domain/experiments/measurement";
import type {
  ArchiveGaps,
  ExperimentFrame,
  ExperimentOverview,
  UnitDetail,
  UnitPage,
} from "../src/domain/experiments/read-model";
import { MAX_UNIT_QUERY_LENGTH } from "../src/domain/experiments/schema";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  records,
  sameDay,
} from "../src/domain/experiments/testing";
import { m } from "../src/paraglide/messages";
import {
  body,
  browser,
  button,
  byRole,
  press,
  render,
  unmount,
  waitFor,
} from "./dom";

const routerModule = await import("@tanstack/react-router");
// Supply measured dimensions for Recharts in the layout-free DOM.
const charts = await import("recharts");
mock.module("recharts", () => ({
  ...charts,
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width: number; height: number }>;
  }) => cloneElement(children, { width: 640, height: 240 }),
}));
let navigation: unknown;
type RouterNavListener = (event: {
  hrefChanged: boolean;
  pathChanged: boolean;
  toLocation: { href?: string; search?: Record<string, unknown> };
}) => void;
const beforeNavigateListeners = new Set<RouterNavListener>();
const emitBeforeNavigate = (event: {
  hrefChanged: boolean;
  pathChanged: boolean;
  toLocation?: { href?: string; search?: Record<string, unknown> };
}) => {
  for (const listener of beforeNavigateListeners) {
    listener({ toLocation: {}, ...event });
  }
};
const router = {
  state: { isLoading: false },
  latestLocation: { href: "/experiments/exp-k" },
  invalidate: async () => {
    emitBeforeNavigate({
      hrefChanged: true,
      pathChanged: false,
      toLocation: { href: router.latestLocation.href },
    });
  },
  preloadRoute: async () => [],
  navigate: async (target: unknown) => {
    navigation = target;
  },
  subscribe: (eventType: string, listener: RouterNavListener) => {
    if (eventType !== "onBeforeNavigate") return () => {};
    beforeNavigateListeners.add(listener);
    return () => {
      beforeNavigateListeners.delete(listener);
    };
  },
};
mock.module("@tanstack/react-router", () => ({
  ...routerModule,
  useRouter: () => router,
  Link: ({
    children,
    params,
  }: {
    children: ReactNode;
    params?: { unit?: string };
  }) => (
    <a
      href={params?.unit ?? "/"}
      onClick={(event) => {
        event.preventDefault();
        const href = params?.unit ? `/experiments/exp/${params.unit}` : "/";
        router.latestLocation = { href };
        emitBeforeNavigate({
          hrefChanged: true,
          pathChanged: true,
          toLocation: { href },
        });
      }}
    >
      {children}
    </a>
  ),
}));
mock.module("../src/functions/photos", () => ({
  getInboxPhotos: async () => [],
}));
const calls: unknown[] = [];
let gaps: ArchiveGaps = { waiting: 0, failed: 0, unread: 0 };
const functions = await import("../src/functions/experiments");
mock.module("../src/functions/experiments", () => ({
  ...functions,
  updateManualReadings: async ({ data }: { data: unknown }) => {
    calls.push(data);
    return [];
  },
  updateExperiment: async ({ data }: { data: unknown }) => {
    calls.push(data);
  },
  updateUnitInitialCounts: async ({ data }: { data: unknown }) => {
    calls.push(data);
  },
  getExperimentArchiveGaps: async () => gaps,
  archiveExperiment: async ({ data }: { data: unknown }) => {
    calls.push(data);
    return { pinnedVersionId: null };
  },
  unarchiveExperiment: async ({ data }: { data: unknown }) => {
    calls.push(data);
  },
}));
let polling = false;
const refresh = await import("../src/ui/hooks/useRefreshOnChange");
mock.module("../src/ui/hooks/useRefreshOnChange", () => ({
  ...refresh,
  useRefreshOnChange: (
    _probe: unknown,
    _current: unknown,
    _ms: number,
    enabled: boolean,
  ) => {
    polling = enabled;
  },
}));
// The experiment owns the alerts and inspector facts. The separate annotation workflow tests exercise canvas editing.
const imageWorkbench =
  await import("../src/features/annotation/ImageWorkbench");
mock.module("../src/features/annotation/ImageWorkbench", () => ({
  ...imageWorkbench,
  ImageSubject: ({
    context,
  }: {
    context: { alert: ReactNode; facts: ReactNode; sections?: ReactNode };
  }) => (
    <>
      {context.alert !== undefined && (
        <div data-image-alerts>{context.alert}</div>
      )}
      {context.sections}
      <dl>{context.facts}</dl>
    </>
  ),
}));
const { UnitWorkbench } =
  await import("../src/features/experiments/UnitWorkbench");
const { ExperimentMenu } =
  await import("../src/features/experiments/ExperimentMenu");
const { ExperimentDialog } =
  await import("../src/features/experiments/ExperimentDialog");
const { ExperimentsTable, experimentSearchText } =
  await import("../src/features/experiments/ExperimentsTable");
type ExperimentTableSearch =
  import("../src/features/experiments/ExperimentsTable").ExperimentTableSearch;
const { RecordCultureEventDialog } =
  await import("../src/features/experiments/RecordCultureEventDialog");
const { TreatmentSummary } =
  await import("../src/features/experiments/TreatmentSummary");
const { UnitsTable } = await import("../src/features/experiments/UnitsTable");
const { DesignField } = await import("../src/features/experiments/DesignField");
const { Button } = await import("../src/ui/kit/Button");
const { ModalHost } = await import("../src/ui/kit/Modal");
const source = records();
const first = observation(1);
const second = observation(2);
const unit = {
  id: "unit",
  code: "A1",
  treatment: "treatment",
  events: [],
  baseline: null,
  initialCount: null,
};
const treatment = {
  id: unit.treatment,
  name: "Control",
  note: "",
  factor: null,
  position: 1,
};
const photo = { ...photograph(unit.id, first), width: 100, height: 100 };
const manual = counted(unit.id, first, { germinated: 7 });
const series: UnitDetail = {
  experiment: source.experiment,
  unit,
  treatments: [treatment],
  observation: first.id,
  records: [{ record: "count", recordedBy: "Lin" }],
  removable: false,
  observations: [
    { observation: first, image: photo, manual },
    { observation: second, image: null, manual: null },
  ],
  navigation: {
    previous: null,
    next: null,
    nextToReview: null,
    position: 1,
    total: 1,
    toReview: 0,
    treatment: null,
  },
  shown: {
    stamp: "before",
    dish: { circle: null, source: "auto", status: "absent" },
    ref: { experiment: source.experiment.id, observationImage: photo.id },
    experimentName: source.experiment.name,
    model: source.model,
    unit,
    observation: first,
    review: {
      ref: { digest: photo.digest, modelId: source.model.id },
      filename: photo.filename,
      width: 100,
      height: 100,
      revisionId: null,
      complete: false,
      annotation: {
        schemaVersion: 1,
        instances: [],
        image: { digest: photo.digest, width: 100, height: 100 },
      },
      detection: null,
      progress: null,
      pendingAi: [],
      pendingScan: null,
      validation: false,
    },
    effectiveVersionId: "v1",
    canInfer: true,
    unclear: false,
    failure: null,
  },
};
const table = { page: 1, pageSize: 50, treatment: null };
const queue = {
  position: { index: 1, total: 1 },
  previous: null,
  next: null,
  nextPending: null,
};
const show = (value: UnitDetail) =>
  render(
    <UnitWorkbench
      series={value}
      tags={[]}
      table={table}
      pendingQueue={queue}
      onCompareChange={() => {}}
    />,
  );
await show({
  ...series,
  observations: series.observations.map((day) => ({ ...day, manual: null })),
});
assert.equal(body.querySelector("[data-image-alerts]"), null);
await show(series);
assert.equal(polling, true);
assert.ok(body.textContent.includes(m.unit_manual_override({ count: 7 })));
assert.ok(
  body.textContent.includes(
    m.unit_recorded_by_value({
      name: "Lin",
      record: m.manual_readings_label(),
    }),
  ),
);
await press(button(m.unit_manual_edit()));
await press(button(m.unit_manual_clear()));
await press(button(m.manual_readings_save()));
assert.deepEqual(calls.pop(), {
  experiment: source.experiment.id,
  observation: first.id,
  readings: [{ unit: unit.id, tally: null }],
});
await waitFor(() => !byRole("dialog").length, "the manual editor closes");
await press(button("Sep 2, 2026"));
assert.deepEqual((navigation as { search: unknown }).search, {
  observation: second.id,
  compare: undefined,
  queue: undefined,
});
await show({
  ...series,
  shown: {
    ...series.shown!,
    canInfer: false,
    failure: {
      digest: photo.digest,
      versionId: "v1",
      error: "retired failure",
    },
  },
});
assert.equal(polling, false);
assert.ok(body.textContent.includes(m.model_counting_inactive()));
assert.equal(button(m.unit_retry()), undefined);
// A doubtful day is marked before it is opened, and the inspector says why.
const doubtful = {
  uncertainty: { boxes: 18, lowConfidenceCount: 6, minScore: 0.31 },
  detectionTally: { germinated: 18 },
};
const doubted = (state: "analyzed" | "reviewed"): UnitDetail => ({
  ...series,
  observation: second.id,
  shown: { ...series.shown!, observation: second },
  observations: [
    {
      observation: first,
      image: null,
      manual: { ...manual, tally: { germinated: 22 } },
    },
    {
      observation: second,
      image: {
        ...photo,
        ...doubtful,
        observation: second.id,
        state,
        annotationTally: state === "reviewed" ? { germinated: 18 } : null,
      },
      manual: null,
    },
  ],
});
const fallen = m.unit_count_drop({ count: 22, day: "Sep 1, 2026" });
const unsure = m.unit_low_confidence({
  low: 6,
  boxes: 18,
  threshold: "50%",
  lowest: "31.0%",
});
const dayMark = () =>
  body
    .querySelector('[role="img"][aria-label*="·"]')
    ?.getAttribute("aria-label");
await show(doubted("analyzed"));
assert.equal(dayMark(), [m.to_review_label(), fallen, unsure].join(" · "));
const facts = () => body.querySelector("dl")?.textContent ?? "";
assert.ok(facts().includes(fallen));
assert.ok(facts().includes(m.unit_confidence_label()));
await show(doubted("reviewed"));
assert.equal(dayMark(), undefined);
assert.ok(facts().includes(fallen));
assert.ok(!facts().includes(m.unit_confidence_label()));
// Stale manual count and unclear exclusion both offer direct manual count actions.
await show({
  ...series,
  observations: [
    {
      observation: first,
      image: { ...photo, unclear: true },
      manual: { ...manual, tally: { ungerminated: 3 } },
    },
    { observation: second, image: null, manual: null },
  ],
});
assert.ok(body.textContent.includes(m.experiment_cell_manual_unanswered()));
assert.ok(body.textContent.includes(m.experiment_cell_excluded_unclear()));
assert.ok(button(m.unit_manual_edit()));
const empty = {
  ...series,
  observation: second.id,
  shown: null,
  unit: { ...unit, events: [event("contaminated", second)] },
};
await show(empty);
assert.ok(
  body.textContent.includes(
    m.experiment_cell_excluded_event({ event: m.culture_event_contaminated() }),
  ),
);
assert.ok(button(m.unit_add_photo()));
assert.ok(button(m.manual_readings_enter()));
await press(button(m.unit_add_photo()));
await waitFor(
  () =>
    byRole("dialog").find((d) => d.textContent.includes(m.unit_add_photo())),
  "the add-photo dialog opens",
);
await press(button(m.ui_cancel()));
await waitFor(() => !byRole("dialog").length, "the photo dialog closes");
await show({
  ...empty,
  experiment: { ...series.experiment, archivedAt: manual.recordedAt },
});
assert.equal(button(m.unit_add_photo()), undefined);
assert.equal(button(m.manual_readings_enter()), undefined);
assert.ok(body.textContent.includes(treatment.name));

const archived = {
  ...source.experiment,
  archivedAt: manual.recordedAt,
  pinnedVersionId: "old",
};
await render(
  <ExperimentMenu
    experiment={archived}
    observations={[]}
    hasRecords
    models={[]}
    versions={[{ id: "old" }]}
    defaultVersionId="new"
  />,
);
await press(body.querySelector('button[aria-haspopup="menu"]'));
assert.deepEqual(
  byRole("menuitem").map((item) => item.textContent),
  [m.experiment_export(), m.experiment_export_long(), m.exp_reopen()],
);
await press(
  byRole("menuitem").find((item) => item.textContent === m.exp_reopen()),
);
assert.ok(byRole("dialog")[0]?.textContent.includes(m.exp_resume_default()));
await press(button(m.exp_reopen()));
assert.deepEqual(calls.pop(), {
  experiment: source.experiment.id,
  followDefault: true,
});
await render(
  <ExperimentMenu
    experiment={archived}
    observations={[]}
    hasRecords
    models={[]}
    versions={[{ id: "old" }]}
    defaultVersionId={null}
  />,
);
await press(body.querySelector('button[aria-haspopup="menu"]'));
await press(
  byRole("menuitem").find((item) => item.textContent === m.exp_reopen()),
);
await press(button(m.exp_reopen()));
assert.deepEqual(calls.pop(), {
  experiment: source.experiment.id,
  followDefault: false,
});

// Archiving asks first only when photographs would be frozen without a reading.
const requestArchive = async () => {
  await render(
    <>
      <ExperimentMenu
        experiment={source.experiment}
        observations={[]}
        hasRecords
        models={[]}
        versions={[]}
        defaultVersionId={null}
      />
      <ModalHost />
    </>,
  );
  await press(body.querySelector('button[aria-haspopup="menu"]'));
  await press(
    byRole("menuitem").find((item) => item.textContent === m.exp_archive()),
  );
};
await requestArchive();
await waitFor(() => calls.length, "a complete experiment archives at once");
assert.deepEqual(calls.splice(0), [{ experiment: source.experiment.id }]);
assert.equal(button(m.exp_archive_anyway()), undefined);
gaps = { waiting: 2, failed: 0, unread: 1 };
await requestArchive();
await waitFor(() => button(m.exp_archive_anyway()), "archiving asks first");
assert.deepEqual(calls, []);
for (const line of [
  m.exp_archive_gaps_waiting({ count: 2 }),
  m.exp_archive_gaps_unread({ count: 1 }),
  m.exp_archive_gaps_description(),
])
  assert.ok(body.textContent.includes(line), line);
assert.ok(!body.textContent.includes(m.exp_archive_gaps_failed({ count: 0 })));
await press(button(m.exp_archive_anyway()));
await waitFor(() => calls.length, "the confirmed experiment archives");
assert.deepEqual(calls.splice(0), [{ experiment: source.experiment.id }]);
await waitFor(
  () => !button(m.exp_archive_anyway()),
  "the archive confirmation closes",
);

const other = { ...treatment, id: "other", name: "Second", position: 2 };
const counts = { n: 1, mean: 19, sd: null, se: null };
await render(
  <TreatmentSummary
    experiment={source.experiment}
    treatments={[treatment, other]}
    observations={[first, second]}
    summary={{
      rateKind: "rate",
      unrated: [{ id: unit.id, code: unit.code, gap: "zero" }],
      cells: [
        {
          treatment: treatment.id,
          observation: second.id,
          count: counts,
          rate: null,
        },
        {
          treatment: other.id,
          observation: second.id,
          count: counts,
          rate: { ...counts, mean: 0.5 },
        },
      ],
    }}
    empty={null}
  />,
);
assert.equal(body.querySelectorAll("figure").length, 2);
assert.ok(
  body.querySelector("a")?.textContent.includes(m.unit_baseline_gap_zero()),
);
await press(button(m.summary_measure_count()));
assert.ok(body.querySelector("table")?.textContent.includes("19.0"));
// Every observation counts the same thing, so a treatment's line has one stroke.
const summaryOf = (
  measurement: ExperimentFrame["experiment"]["measurement"],
  rate: typeof counts | null,
) => (
  <TreatmentSummary
    key={measurement.baselineMode}
    experiment={{ ...source.experiment, measurement }}
    treatments={[treatment]}
    observations={[first, second, observation(3), observation(4)]}
    summary={{
      rateKind: rateKind(measurement),
      unrated: [],
      cells: [1, 2, 3, 4].map((day) => ({
        treatment: treatment.id,
        observation: observation(day).id,
        count: counts,
        rate,
      })),
    }}
    empty={null}
  />
);
await render(summaryOf(measuredDay(), null));
assert.deepEqual(
  [...body.querySelectorAll("path.recharts-line-curve")].map(
    (path) => (path.getAttribute("d")?.match(/[ML]/g) ?? []).length,
  ),
  [4],
);
// The charts, the table and the switch all name a visible proportion as one.
await render(summaryOf(sameDay(), { ...counts, mean: 0.5 }));
assert.ok(!body.textContent.includes(m.summary_measure_rate()));
for (const title of [
  m.summary_longitudinal({ measure: m.visible_proportion_label() }),
  m.summary_chart_title({ measure: m.visible_proportion_label() }),
])
  assert.ok(body.textContent.includes(title), title);
assert.ok(
  body
    .querySelector("table")
    ?.textContent.includes(m.visible_proportion_label()),
);
await render(summaryOf(fixedCount(50), { ...counts, mean: 0.5 }));
assert.ok(!body.textContent.includes(m.visible_proportion_label()));
assert.ok(
  body.textContent.includes(
    m.measurement_formula_fixed_count({ numerator: "Germinated", count: "50" }),
  ),
);
await render(
  <RecordCultureEventDialog
    experiment={series.experiment.id}
    observations={[first, second]}
    defaultObservationId={first.id}
    choice={{ units: [unit] }}
    open
    onClose={() => {}}
    onDone={() => {}}
  />,
);
assert.ok(
  byRole("combobox").some((control) =>
    control.textContent.includes("Sep 1, 2026"),
  ),
);
assert.ok(body.textContent.includes(m.culture_desc_contaminated()));
// The measurement is set on the experiment, and says what it computes before it is saved.
const editMeasurement = (
  measurement: ExperimentFrame["experiment"]["measurement"],
) =>
  render(
    <ExperimentDialog
      key={measurement.baselineMode}
      experiment={{ ...source.experiment, measurement }}
      observations={[
        {
          ...first,
          photographed: 0,
          available: 1,
          vacant: 1,
          manualCoverage: ["germinated"],
        },
      ]}
      models={[{ ...source.model, currentVersionId: null }]}
      open
      onClose={() => {}}
    />,
  );
const chooseMode = (label: string) =>
  press(
    Array.from(body.querySelectorAll("label")).find((node) =>
      node.textContent.startsWith(label),
    ),
  );
await editMeasurement(fixedCount(50));
assert.ok(
  body.textContent.includes(
    m.measurement_formula_fixed_count({ numerator: "Germinated", count: "50" }),
  ),
);
assert.ok(!body.textContent.includes(m.measurement_manual_incomplete()));
await chooseMode(m.visible_proportion_label());
assert.ok(
  body.textContent.includes(m.measurement_manual_incomplete()),
  "counts entered as one number lack what a visible proportion divides by",
);
await chooseMode(m.measurement_mode_fixed_count());
assert.ok(!body.textContent.includes(m.measurement_manual_incomplete()));
await press(button(m.experiment_save_changes()));
assert.deepEqual(
  (calls.pop() as unknown as { measurement: unknown }).measurement,
  fixedCount(50),
);
await editMeasurement(measuredDay());
await chooseMode(m.measurement_mode_fixed_count());
await press(button(m.experiment_save_changes()));
assert.equal(calls.length, 0, "a fixed count is not saved without its number");
await chooseMode(m.measurement_mode_measured_day());
await press(button(m.experiment_save_changes()));
assert.deepEqual(
  (calls.pop() as unknown as { measurement: unknown }).measurement,
  measuredDay(),
);

const overview = {
  model: source.model,
  experiment: { ...source.experiment, notes: "Sucrose series" },
  pendingAiImages: 3,
  lastObservedOn: second.observedOn,
  treatments: 1,
  units: 1,
  observations: 2,
  effectiveVersionId: null,
};
const newer = {
  ...overview,
  pendingAiImages: 0,
  lastObservedOn: null,
  model: { ...source.model, id: "other", name: "Root model" },
  experiment: {
    ...source.experiment,
    id: "other",
    name: "Trial B",
    createdAt: "2027-01-01T12:00:00.000Z",
  },
};
const archivedOverview = {
  ...overview,
  lastObservedOn: null,
  experiment: {
    ...overview.experiment,
    id: "archived-with-pending",
    name: "Archived trial",
    archivedAt: manual.recordedAt,
    createdAt: "2025-01-01T12:00:00.000Z",
  },
};
function ControlledExperiments({
  experiments,
}: {
  experiments: ExperimentOverview[];
}) {
  const [search, setSearch] = useState<ExperimentTableSearch>({
    query: "",
    model: null,
    sort: "created",
    page: 1,
  });
  return (
    <ExperimentsTable
      experiments={experiments}
      search={search}
      onSearchChange={(patch) =>
        setSearch((previous) => ({ ...previous, ...patch }))
      }
      empty={null}
    />
  );
}
await render(
  <ControlledExperiments experiments={[overview, newer, archivedOverview]} />,
);
const list = () =>
  Array.from(body.querySelectorAll("tbody tr")).map((row) => row.textContent);
assert.ok(list()[0]?.includes("Trial B"));
assert.ok(list()[1]?.includes(m.model_pending_images({ count: 3 })));
assert.ok(list()[2]?.includes("Archived trial"));
assert.ok(!list()[2]?.includes(m.model_pending_images({ count: 3 })));
assert.ok(experimentSearchText(overview).toLowerCase().includes("sucrose"));
assert.ok(experimentSearchText(newer).includes("Root model"));
await press(body.querySelector(`[aria-label="${m.exp_sort()}"]`));
await press(
  await waitFor(
    () =>
      byRole("option").find(
        (opt) => opt.textContent === m.experiment_column_last_observed(),
      ),
    "sort options open",
  ),
);
assert.ok(list()[1]?.includes("Trial B"));
await press(body.querySelector(`[aria-label="${m.model_label()}"]`));
await press(
  await waitFor(
    () => byRole("option").find((opt) => opt.textContent === "Root model"),
    "model options open",
  ),
);
assert.equal(list().length, 1);
assert.ok(list()[0]?.includes("Trial B"));

// UnitsTable clears selection across experiments and page round-trips, preserves in-flight typing, and commits pending queries on treatment changes.
const secondTreatment = {
  id: "treatment-2",
  name: "High salt",
  note: "",
  factor: null,
  position: 2,
};
const unitFrame = (id: string): ExperimentFrame => ({
  experiment: { ...source.experiment, id },
  model: source.model,
  treatments: [
    { ...treatment, units: 2, hasRecords: false },
    { ...secondTreatment, units: 1, hasRecords: false },
  ],
  observations: [
    {
      ...first,
      manualCoverage: null,
      photographed: 0,
      available: 3,
      vacant: 3,
    },
  ],
  hasRecords: false,
  progress: { photographs: 0, waiting: 0, waitingDigest: "" },
  defaultVersionId: null,
  effectiveVersionId: null,
  pendingAiImages: 0,
  firstPendingUnit: null,
  firstPendingObservation: null,
});
const unitPage = (overrides: Partial<UnitPage> = {}): UnitPage => ({
  rows: [
    {
      unit,
      baseline: null,
      cells: [
        {
          observation: first.id,
          image: null,
          manual: null,
          reading: null,
          unfoundClasses: [],
          exclusion: null,
          denominator: null,
          rate: null,
          countDrop: null,
        },
      ],
    },
  ],
  treatment: null,
  total: 3,
  page: 1,
  pageSize: 1,
  pages: 3,
  ...overrides,
});
const pageChanges: unknown[] = [];
await render(
  <UnitsTable
    frame={unitFrame("exp-a")}
    units={unitPage()}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await press(
  body.querySelector(`input[type="checkbox"][aria-label="${unit.code}"]`) ??
    body.querySelector(`[role="checkbox"][aria-label="${unit.code}"]`),
);
assert.ok(
  body.textContent?.includes(m.experiment_selection_count({ count: 1 })),
);
// Switching to page 2 and returning to page 1 must not resurrect the selection.
await render(
  <UnitsTable
    frame={unitFrame("exp-a")}
    units={unitPage({ page: 2 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.ok(
  !body.textContent?.includes(m.experiment_selection_count({ count: 1 })),
);
await render(
  <UnitsTable
    frame={unitFrame("exp-a")}
    units={unitPage({ page: 1 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.ok(
  !body.textContent?.includes(m.experiment_selection_count({ count: 1 })),
);
// Switching to another experiment at the same page and filter must clear selection too.
await press(
  body.querySelector(`input[type="checkbox"][aria-label="${unit.code}"]`) ??
    body.querySelector(`[role="checkbox"][aria-label="${unit.code}"]`),
);
assert.ok(
  body.textContent?.includes(m.experiment_selection_count({ count: 1 })),
);
await render(
  <UnitsTable
    frame={unitFrame("exp-b")}
    units={unitPage()}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.ok(
  !body.textContent?.includes(m.experiment_selection_count({ count: 1 })),
);

// In-flight loader response must not overwrite newer keystrokes, and changing treatment commits the pending query.
const typeInto = async (
  input: NonNullable<ReturnType<typeof body.querySelector>>,
  value: string,
) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      browser.HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new browser.Event("input", { bubbles: true }));
  });
};
const pressEnter = async (
  input: NonNullable<ReturnType<typeof body.querySelector>>,
) => {
  await act(async () => {
    input.dispatchEvent(
      new browser.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
};
const waitDebounce = () => new Promise((resolve) => setTimeout(resolve, 220));
const searchInput = () =>
  body.querySelector(`input[aria-label="${m.experiment_units_search()}"]`);
await typeInto(searchInput()!, "A");
await waitDebounce();
await typeInto(searchInput()!, "AB");
await render(
  <UnitsTable
    frame={unitFrame("exp-b")}
    units={unitPage({ query: "A" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "AB",
  "stale loader query response must not clobber newer keystrokes",
);
await press(body.querySelector(`[aria-label="${m.treatment_label()}"]`));
await press(
  await waitFor(
    () =>
      byRole("option").find((opt) => opt.textContent?.includes("High salt")),
    "treatment options open",
  ),
);
assert.deepEqual(pageChanges.at(-1), {
  treatment: secondTreatment.id,
  q: "AB",
  page: 1,
  size: 1,
});

// Deleting text after a search request starts must not revert when the stale response arrives.
await render(
  <UnitsTable
    frame={unitFrame("exp-c")}
    units={unitPage()}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await typeInto(searchInput()!, "A");
await pressEnter(searchInput()!);
await typeInto(searchInput()!, "");
await render(
  <UnitsTable
    frame={unitFrame("exp-c")}
    units={unitPage({ query: "A" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "",
  "stale response must not restore text the user already deleted",
);
await typeInto(searchInput()!, "B");
await waitDebounce();
assert.deepEqual(pageChanges.at(-1), {
  treatment: undefined,
  q: "B",
  page: 1,
  size: 1,
});

// An external history navigation must cancel any pending search debounce and adopt the history query.
await render(
  <UnitsTable
    frame={unitFrame("exp-d")}
    units={unitPage({ query: "first" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
const changesBeforeHistory = pageChanges.length;
await typeInto(searchInput()!, "draft");
await render(
  <UnitsTable
    frame={unitFrame("exp-d")}
    units={unitPage({ query: "history-target" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "history-target",
  "external history navigation updates the search input",
);
await waitDebounce();
assert.equal(
  pageChanges.length,
  changesBeforeHistory,
  "external history navigation cancels any pending search debounce",
);

// Page-only history navigation keeping the same query and treatment also cancels pending search debounce.
await render(
  <UnitsTable
    frame={unitFrame("exp-e")}
    units={unitPage({ page: 2, query: "first" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
const changesBeforePageHistory = pageChanges.length;
await typeInto(searchInput()!, "draft");
await render(
  <UnitsTable
    frame={unitFrame("exp-e")}
    units={unitPage({ page: 1, query: "first" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "first",
  "page-only history navigation restores the committed query",
);
await waitDebounce();
assert.equal(
  pageChanges.length,
  changesBeforePageHistory,
  "page-only history navigation cancels any pending search debounce",
);

// History navigation to another page with the same query is not confused with a queued page-1 search commit.
await render(
  <UnitsTable
    frame={unitFrame("exp-f")}
    units={unitPage({ page: 1, query: "first" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await typeInto(searchInput()!, "other");
await pressEnter(searchInput()!);
await typeInto(searchInput()!, "first");
await pressEnter(searchInput()!);
const changesBeforeQueuedHistory = pageChanges.length;
await typeInto(searchInput()!, "draft");
await render(
  <UnitsTable
    frame={unitFrame("exp-f")}
    units={unitPage({ page: 2, query: "first" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "first",
  "history navigation to page 2 is not mistaken for a queued page-1 commit",
);
await waitDebounce();
assert.equal(
  pageChanges.length,
  changesBeforeQueuedHistory,
  "history navigation to page 2 cancels the pending draft search",
);

// Browser Back/Forward (popstate) immediately cancels pending debounces and clears stale own commits.
await render(
  <UnitsTable
    frame={unitFrame("exp-g")}
    units={unitPage({ page: 1, query: "first" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await typeInto(searchInput()!, "other");
await pressEnter(searchInput()!);
await typeInto(searchInput()!, "first");
await pressEnter(searchInput()!);
const changesBeforePop = pageChanges.length;
await typeInto(searchInput()!, "draft");
await act(async () => {
  window.dispatchEvent(new window.Event("popstate"));
});
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "first",
  "popstate immediately restores the last rendered query even when loader state does not change",
);
await waitDebounce();
assert.equal(
  pageChanges.length,
  changesBeforePop,
  "popstate cancels any pending search debounce even before loader data arrives",
);
await render(
  <UnitsTable
    frame={unitFrame("exp-g")}
    units={unitPage({ page: 1, query: "other" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "other",
  "popstate clears stale queued commits so history target is adopted",
);

// Clearing filters while a previous search is in-flight does not wipe subsequent typing when both responses land.
await render(
  <UnitsTable
    frame={unitFrame("exp-h")}
    units={unitPage({ page: 1 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await typeInto(searchInput()!, "A");
await pressEnter(searchInput()!);
await press(button(m.clear_filters()));
await typeInto(searchInput()!, "B");
await render(
  <UnitsTable
    frame={unitFrame("exp-h")}
    units={unitPage({ page: 1, query: "A" })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await render(
  <UnitsTable
    frame={unitFrame("exp-h")}
    units={unitPage({ page: 1 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "B",
  "in-flight clearFilters responses must not wipe new typing",
);

// A search submitted while a treatment change is still pending carries the pending treatment and preserves newer typing.
await render(
  <UnitsTable
    frame={unitFrame("exp-i")}
    units={unitPage({ page: 1 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
await press(body.querySelector(`[aria-label="${m.treatment_label()}"]`));
await press(
  await waitFor(
    () =>
      byRole("option").find((opt) => opt.textContent?.includes("High salt")),
    "treatment options open for pending search test",
  ),
);
await typeInto(searchInput()!, "after");
await pressEnter(searchInput()!);
assert.deepEqual(pageChanges.at(-1), {
  treatment: secondTreatment.id,
  q: "after",
  page: 1,
  size: 1,
});
await typeInto(searchInput()!, "newer draft");
await render(
  <UnitsTable
    frame={unitFrame("exp-i")}
    units={unitPage({
      page: 1,
      treatment: secondTreatment.id,
      query: "after",
    })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value,
  "newer draft",
  "pending treatment + search response must not erase newer draft typing",
);
await waitDebounce();
assert.deepEqual(pageChanges.at(-1), {
  treatment: secondTreatment.id,
  q: "newer draft",
  page: 1,
  size: 1,
});

// Unit search clamps pasted queries to MAX_UNIT_QUERY_LENGTH so the input matches route validation.
await render(
  <UnitsTable
    frame={unitFrame("exp-j")}
    units={unitPage({ page: 1 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
const overlong = "x".repeat(MAX_UNIT_QUERY_LENGTH + 25);
await typeInto(searchInput()!, overlong);
assert.equal(
  (searchInput() as unknown as { value: string } | null)?.value.length,
  MAX_UNIT_QUERY_LENGTH,
  "search input clamps text to MAX_UNIT_QUERY_LENGTH",
);
await pressEnter(searchInput()!);
assert.deepEqual(pageChanges.at(-1), {
  treatment: undefined,
  q: "x".repeat(MAX_UNIT_QUERY_LENGTH),
  page: 1,
  size: 1,
});

// Clicking a unit link within the debounce window cancels the pending search, while background invalidation does not.
await render(
  <UnitsTable
    frame={unitFrame("exp-k")}
    units={unitPage({ page: 1 })}
    onPage={(change) => pageChanges.push(change)}
  />,
);
const changesBeforeLink = pageChanges.length;
await typeInto(searchInput()!, "leaving");
await press(body.querySelector(`a[href="${unit.id}"]`));
await waitDebounce();
assert.equal(
  pageChanges.length,
  changesBeforeLink,
  "navigating to a unit cancels any pending search debounce",
);
await typeInto(searchInput()!, "kept");
await router.invalidate();
await waitDebounce();
assert.deepEqual(pageChanges.at(-1), {
  treatment: undefined,
  q: "kept",
  page: 1,
  size: 1,
});
const changesBeforeTab = pageChanges.length;
await typeInto(searchInput()!, "tab-draft");
router.latestLocation = { href: "/experiments/exp-k?tab=summary" };
emitBeforeNavigate({
  hrefChanged: true,
  pathChanged: false,
  toLocation: {
    href: "/experiments/exp-k?tab=summary",
    search: { tab: "summary" },
  },
});
await waitDebounce();
assert.equal(
  pageChanges.length,
  changesBeforeTab,
  "switching away from the units tab cancels any pending search debounce",
);

// The denominator column follows the measurement: a day's count, a set number, or none.
const measured = (
  measurement: ExperimentFrame["experiment"]["measurement"],
  baseline: UnitPage["rows"][number]["baseline"],
) => {
  const frame = unitFrame(`exp-${measurement.baselineMode}`);
  const [row] = unitPage().rows;
  return render(
    <UnitsTable
      frame={{ ...frame, experiment: { ...frame.experiment, measurement } }}
      units={unitPage({ rows: [{ ...row!, baseline }] })}
      onPage={() => {}}
    />,
  );
};
const headings = () =>
  Array.from(body.querySelectorAll("th")).map((cell) => cell.textContent);
const shared = { gap: null, named: false, wanted: false };
await measured(measuredDay(), {
  ...shared,
  observation: first.id,
  count: 20,
  source: "review",
});
assert.ok(headings().includes(m.unit_baseline_column()));
assert.equal(
  Array.from(body.querySelectorAll("td button")).length,
  0,
  "one observation leaves no other day to choose",
);
await measured(sameDay(), null);
assert.ok(!headings().includes(m.unit_baseline_column()));
assert.ok(!headings().includes(m.unit_initial_count()));
await measured(fixedCount(50), {
  ...shared,
  observation: null,
  count: 50,
  source: "fixed",
});
assert.ok(headings().includes(m.unit_initial_count()));
await press(
  Array.from(body.querySelectorAll("td button")).find((node) =>
    node.textContent.includes("50"),
  ),
);
await waitFor(() => byRole("dialog").length, "the initial count dialog opens");
await typeInto(byRole("dialog")[0]!.querySelector("input")!, "48");
await press(button(m.unit_initial_count_save()));
assert.deepEqual(calls.pop(), {
  experiment: "exp-fixed_count",
  units: [unit.id],
  initialCount: 48,
});
await waitFor(
  () => !byRole("dialog").length,
  "the initial count dialog closes",
);

// DesignField flags an unnamed treatment row that has a filled factor on validation.
await render(
  <DesignField
    disabled={false}
    showValidation
    rows={[
      {
        id: 0,
        name: "Control",
        replicates: 3,
        factor: { name: "", level: "", unit: "" },
      },
      {
        id: 1,
        name: "",
        replicates: 3,
        factor: { name: "NaCl", level: "50", unit: "mM" },
      },
    ]}
    onChange={() => {}}
  />,
);
assert.ok(
  byRole("alert").some(
    (node) => node.textContent === m.treatment_name_required(),
  ),
  "unnamed row with a factor must show a validation alert",
);

// Plain icon-only Button emits the shared .ui-button-icon-only class used by Table row actions.
await render(<Button aria-label="Add" icon={Plus} size="small" />);
assert.ok(
  body.querySelector("button.ui-button-icon-only.ui-button-icon-only-small"),
  "icon-only Button includes base .ui-button-icon-only class",
);

await unmount();
console.log("Experiment workflow controls passed");
