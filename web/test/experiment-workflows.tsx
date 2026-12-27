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

import {
  analysisFrame,
  unitAnalysis,
} from "../src/domain/experiments/analysis";
import {
  type TreatmentEvidence,
  type TreatmentEvidenceRequest,
  treatmentEvidence,
} from "../src/domain/experiments/evidence";
import { rateKind } from "../src/domain/experiments/measurement";
import type {
  ArchiveGaps,
  ExperimentFrame,
  ExperimentOverview,
  ManualEntryRow,
  UnitDetail,
  UnitPage,
} from "../src/domain/experiments/read-model";
import type { ResultRelease } from "../src/domain/experiments/releases";
import {
  diffResults,
  experimentResult,
  type ResultOverview,
} from "../src/domain/experiments/result";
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
let invalidations = 0;
const router = {
  state: { isLoading: false },
  latestLocation: { href: "/experiments/exp-k" },
  invalidate: async () => {
    invalidations++;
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
  useNavigate: () => router.navigate,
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
/** What the next save of manual counts is refused with. */
let refusal: unknown = null;
let entryRows: ManualEntryRow[] = [];
let evidence: (
  request: TreatmentEvidenceRequest,
) => TreatmentEvidence | null = () => null;
const functions = await import("../src/functions/experiments");
mock.module("../src/functions/experiments", () => ({
  ...functions,
  updateManualReadings: async ({ data }: { data: unknown }) => {
    calls.push(data);
    if (refusal !== null) {
      const thrown = refusal;
      refusal = null;
      throw thrown;
    }
    return [];
  },
  getManualEntry: async () => entryRows,
  getTreatmentEvidence: async ({
    data,
  }: {
    data: TreatmentEvidenceRequest;
  }) => {
    calls.push(data);
    return evidence(data);
  },
  createExperimentRelease: async ({
    data,
  }: {
    data: { label: string; note: string };
  }): Promise<ResultRelease> => {
    calls.push(data);
    return { ...released, id: "release-2", version: 2, ...data };
  },
  getReleaseComparison: async ({ data }: { data: unknown }) => {
    calls.push(data);
    return diffResults(frozen, current);
  },
  getReleaseSummary: async ({
    data,
  }: {
    data: unknown;
  }): Promise<ResultOverview> => {
    calls.push(data);
    return {
      design: frozen.design,
      summary: frozen.summary,
      release: released,
      fingerprint: "kept",
    };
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
const { ReleasesDrawer } =
  await import("../src/features/experiments/ReleasesDrawer");
const { UnitsTable } = await import("../src/features/experiments/UnitsTable");
const { DayComparison, DayCountsSection } =
  await import("../src/features/experiments/DayComparison");
const { DesignField } = await import("../src/features/experiments/DesignField");
const { EnterManualReadingsDialog } =
  await import("../src/features/experiments/EnterManualReadingsDialog");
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
const photo = {
  ...photograph(unit.id, first),
  width: 100,
  height: 100,
  dish: null,
};
const manual = counted(unit.id, first, { germinated: 7 });
const series: Omit<UnitDetail, "analysis"> = {
  experiment: source.experiment,
  unit,
  treatments: [treatment],
  observation: first.id,
  records: [{ record: "count", recordedBy: "Lin" }],
  manualHistory: [],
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
const show = (value: typeof series) =>
  render(
    <UnitWorkbench
      series={{
        ...value,
        analysis: unitAnalysis(
          value.unit,
          value.observations,
          analysisFrame(
            value.experiment,
            value.observations.map((day) => day.observation),
          ),
        ),
      }}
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
assert.ok(body.textContent.includes(m.manual_readings_clearing()));
await press(button(m.manual_readings_save()));
assert.deepEqual(calls.pop(), {
  experiment: source.experiment.id,
  observation: first.id,
  readings: [
    { unit: unit.id, tally: null, expectedRevisionId: manual.revisionId },
  ],
});
await waitFor(() => !byRole("dialog").length, "the manual editor closes");
// A count someone else changed meanwhile is not overwritten: the form offers theirs to start from.
const shownCounts = () =>
  Array.from(byRole("dialog")[0]!.querySelectorAll("input[aria-label]")).map(
    (input) => (input as unknown as HTMLInputElement).value,
  );
const latest = {
  ...manual,
  revisionId: "9e3bb3f6-3f5f-4d6c-9a0c-0f4f6a1d2b3c",
  tally: { ungerminated: 1, germinated: 8 },
};
await press(button(m.unit_manual_edit()));
await press(button(m.unit_manual_clear()));
refusal = {
  kind: "business_failure",
  code: "manual_reading_conflict",
  category: "conflict",
  details: {
    overtaken: [{ id: "11111111-1111-4111-8111-111111111111", code: "A1" }],
  },
};
entryRows = [
  { unit: { id: "neighbour", code: "A0" }, manual: null, photographed: null },
  { unit, manual: latest, photographed: null },
];
await press(button(m.manual_readings_save()));
calls.pop();
await waitFor(
  () => button(m.manual_readings_load_latest()),
  "the form offers the latest counts",
);
assert.ok(
  body.textContent.includes(m.error_manual_reading_overtaken({ units: "A1" })),
);
await press(button(m.manual_readings_load_latest()));
await waitFor(
  () => !button(m.manual_readings_load_latest()),
  "the latest counts are loaded",
);
assert.deepEqual(
  shownCounts(),
  ["8", "1"],
  "still this unit's counts, though the whole treatment was read again",
);
await press(button(m.unit_manual_clear()));
await press(button(m.manual_readings_save()));
assert.deepEqual(calls.pop(), {
  experiment: source.experiment.id,
  observation: first.id,
  readings: [
    { unit: unit.id, tally: null, expectedRevisionId: latest.revisionId },
  ],
});
await waitFor(() => !byRole("dialog").length, "the manual editor closes again");
// Every count the unit has had that day stays readable, those withdrawn included.
await show({
  ...series,
  manualHistory: [
    {
      id: "r3",
      number: 3,
      tally: { germinated: 9, ungerminated: 4 },
      recordedAt: manual.recordedAt,
      recordedBy: null,
    },
    {
      id: "r2",
      number: 2,
      tally: null,
      recordedAt: manual.recordedAt,
      recordedBy: "Mei",
    },
    {
      id: "r1",
      number: 1,
      tally: { germinated: 7 },
      recordedAt: manual.recordedAt,
      recordedBy: "Lin",
    },
  ],
});
assert.ok(!body.textContent.includes(m.manual_history_withdrawn()));
await press(button(m.manual_history_label({ count: 3 })));
const history = Array.from(body.querySelectorAll("section ol li")).map(
  (item) => item.textContent,
);
assert.equal(history.length, 3);
const unsigned = "#3Germinated 9 · Ungerminated 4";
assert.ok(history[0]!.startsWith(unsigned));
assert.ok(
  !history[0]!.slice(unsigned.length).includes(" · "),
  "a count whose author is not on record names nobody",
);
assert.ok(history[1]!.startsWith(`#2${m.manual_history_withdrawn()}Mei`));
await show(series);
assert.ok(
  !body.textContent.includes(m.manual_history_label({ count: 1 })),
  "a day never counted by hand has no history to open",
);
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
const doubted = (state: "analyzed" | "reviewed"): typeof series => ({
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
    releases={0}
    onReleases={() => {}}
    models={[]}
    versions={[{ id: "old" }]}
    defaultVersionId="new"
  />,
);
await press(body.querySelector('button[aria-haspopup="menu"]'));
assert.deepEqual(
  byRole("menuitem").map((item) => item.textContent),
  [
    m.experiment_export(),
    m.experiment_export_long(),
    m.release_menu(),
    m.corpus_manage_sources(),
    m.exp_reopen(),
  ],
);
// Whether its photographs become samples is the model's business, so it is decided there.
await press(
  byRole("menuitem").find(
    (item) => item.textContent === m.corpus_manage_sources(),
  ),
);
assert.deepEqual(navigation, {
  to: "/models/$model",
  params: { model: archived.modelId },
  search: { tab: "samples", sources: true },
});
navigation = undefined;
await press(body.querySelector('button[aria-haspopup="menu"]'));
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
    releases={0}
    onReleases={() => {}}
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
        releases={0}
        onReleases={() => {}}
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
    fingerprint="now"
    summary={{
      rateKind: "rate",
      unrated: [{ id: unit.id, code: unit.code, gap: "zero" }],
      cells: [
        {
          treatment: treatment.id,
          observation: second.id,
          count: counts,
          rate: null,
          compositionChange: { count: null, rate: null },
        },
        {
          treatment: other.id,
          observation: second.id,
          count: counts,
          rate: { ...counts, mean: 0.5 },
          compositionChange: { count: null, rate: null },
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
    fingerprint="now"
    summary={{
      rateKind: rateKind(measurement),
      unrated: [],
      cells: [1, 2, 3, 4].map((day) => ({
        treatment: treatment.id,
        observation: observation(day).id,
        count: counts,
        rate,
        compositionChange: { count: null, rate: null },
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
// An experiment whose records are gone but whose result is published still cannot be deleted.
for (const [count, disabled] of [
  [0, false],
  [1, true],
] as const) {
  await render(
    <ExperimentMenu
      key={count}
      experiment={source.experiment}
      observations={[]}
      hasRecords={false}
      releases={count}
      onReleases={() => {}}
      models={[]}
      versions={[]}
      defaultVersionId={null}
    />,
  );
  await press(body.querySelector('button[aria-haspopup="menu"]'));
  const item = byRole("menuitem").find(
    (item) => item.textContent === m.experiment_menu_delete(),
  );
  assert.equal(item?.getAttribute("aria-disabled") === "true", disabled);
}

// Any number in the summary opens the units behind it, counted or not.
const dishes = ["a", "b", "c"].map((id, index) => ({
  ...unit,
  id,
  code: `A${index + 1}`,
}));
const [kept, lost, late] = dishes.map(({ id }) => id) as [
  string,
  string,
  string,
];
const signed = { number: 2, recordedBy: "Mei" };
const currentRecords = {
  ...source,
  experiment: { ...source.experiment, measurement: fixedCount(50) },
  treatments: [treatment],
  observations: [first, second],
  units: [
    dishes[0]!,
    { ...dishes[1]!, events: [event("contaminated", second)] },
    dishes[2]!,
  ],
  images: [
    photograph(lost, second, { detectionTally: { germinated: 5 } }),
    photograph(late, second, {
      detectionTally: { germinated: 45 },
      uncertainty: { boxes: 45, lowConfidenceCount: 9, minScore: 0.31 },
    }),
  ],
  manualReadings: [
    counted(kept, first, { germinated: 40 }),
    counted(lost, first, { germinated: 10 }),
    { ...counted(kept, second, { germinated: 40 }), ...signed },
  ],
};
const current = experimentResult(currentRecords);
const frozen = experimentResult({
  ...currentRecords,
  effectiveVersionId: "v1",
  units: dishes,
});
const released: ResultRelease = {
  id: "release-1",
  experiment: source.experiment.id,
  version: 1,
  kind: "published",
  label: "Mid-term",
  note: "For the group meeting",
  createdAt: manual.recordedAt,
  createdBy: "Lin",
  effectiveVersionId: "v1",
};
const days = current.design.observations;
evidence = (request) =>
  request.release === null
    ? treatmentEvidence(current, request, { release: null, fingerprint: "now" })
    : treatmentEvidence(frozen, request, {
        release: released,
        fingerprint: "kept",
      });
await render(
  <TreatmentSummary
    key="evidence"
    experiment={currentRecords.experiment}
    treatments={[treatment]}
    observations={days}
    fingerprint="now"
    summary={current.summary}
    empty={null}
  />,
);
const changedNote = m.composition_changed({
  day: "Sep 1, 2026",
  left: "1",
  joined: "1",
});
assert.equal(
  body.querySelectorAll(`table [aria-label="${changedNote}"]`).length,
  1,
  "only the day whose units differ is marked",
);
await press(
  Array.from(body.querySelectorAll("td button")).find((node) =>
    node.textContent.includes(
      m.evidence_open({ treatment: treatment.name, day: "Sep 2, 2026" }),
    ),
  ),
);
const drawer = () => byRole("dialog")[0]?.textContent ?? "";
await waitFor(() => drawer(), "the evidence opens");
assert.deepEqual(calls.pop(), {
  experiment: source.experiment.id,
  release: null,
  treatment: treatment.id,
  observation: second.id,
});
assert.ok(!drawer().includes(m.evidence_stale_title()));
// 40/50 and 45/50 count; the contaminated unit is listed with its reason and its numbers.
for (const text of [
  "85.0% ± 7.1%",
  m.summary_n({ count: 2 }),
  m.measurement_formula_fixed_count({ numerator: "Germinated", count: "50" }),
  "40 / 50",
  "Manual count #2 · Mei",
  m.measurement_mode_fixed_count(),
  "Contaminated · Sep 2, 2026",
  m.unit_low_confidence({
    low: 9,
    boxes: 45,
    threshold: "50%",
    lowest: "31.0%",
  }),
  // The mean rose by 35 points, and not at all for the one unit counted on both days.
  "+35.0 pts",
  "0.0 pts",
  m.composition_note(),
  "A2 (Contaminated · Sep 2, 2026)",
  `A3 (Sep 1, 2026: ${m.evidence_absent_unrecorded()})`,
])
  assert.ok(drawer().includes(text), `the evidence says ${text}`);
assert.deepEqual(
  Array.from(byRole("dialog")[0]!.querySelectorAll("td a")).map(
    (link) => link.textContent,
  ),
  ["A1", "A3", "A2"],
  "units that count come first, and each opens its workbench",
);
const closeEvidence = async () => {
  await press(byRole("dialog").at(-1)!.querySelector(".ui-drawer-close"));
};
await closeEvidence();
await waitFor(() => !byRole("dialog").length, "the evidence closes");

// Evidence newer than the page is shown by its own design, and says that the page is behind.
const openEvidence = (day: string, name = treatment.name) =>
  press(
    Array.from(body.querySelectorAll("td button")).find((node) =>
      node.textContent.includes(m.evidence_open({ treatment: name, day })),
    ),
  );
const renamed = {
  ...current,
  design: {
    ...current.design,
    treatments: [{ ...treatment, name: "Renamed" }],
  },
};
evidence = (request) =>
  treatmentEvidence(renamed, request, { release: null, fingerprint: "later" });
await openEvidence("Sep 2, 2026");
await waitFor(
  () => drawer().includes(m.evidence_stale_title()),
  "evidence newer than the page says so",
);
assert.ok(drawer().includes("Renamed"));
calls.splice(0);
const before = invalidations;
await press(button(m.evidence_stale_refresh()));
await waitFor(() => calls.length, "refreshing reads the evidence again");
assert.equal(invalidations, before + 1, "refreshing reads the page again");
calls.splice(0);
await closeEvidence();
await waitFor(() => !byRole("dialog").length, "the later evidence closes");
evidence = (request) =>
  treatmentEvidence(frozen, request, {
    release: released,
    fingerprint: "kept",
  });

// Results are published, exported again and compared from one drawer.
gaps = { waiting: 0, failed: 0, unread: 0 };
const showReleases = (initial: ResultRelease[]) =>
  render(
    <ReleasesDrawer
      experiment={currentRecords.experiment}
      hasRecords
      initial={initial}
      open
      onClose={() => {}}
    />,
  );
await showReleases([]);
assert.ok(drawer().includes(m.releases_empty()));
await showReleases([released]);
assert.ok(drawer().includes("v1 · Mid-term"));
assert.ok(drawer().includes("For the group meeting"));
assert.deepEqual(
  Array.from(byRole("dialog")[0]!.querySelectorAll("a")).map((link) =>
    link.getAttribute("href"),
  ),
  ["workbook", "records.csv"].map(
    (file) => `/experiments/${source.experiment.id}/releases/release-1/${file}`,
  ),
);
gaps = { waiting: 0, failed: 1, unread: 0 };
await press(button(m.release_publish()));
await waitFor(
  () => button(m.release_publish_anyway()),
  "publishing says what is unfinished first",
);
assert.ok(body.textContent.includes(m.exp_archive_gaps_failed({ count: 1 })));
await press(button(m.release_publish_anyway()));
assert.ok(body.textContent.includes(m.release_field_label_required()));
assert.equal(calls.length, 0, "a version without a label is not published");
await act(async () => {
  const input = body.querySelector(
    `input[placeholder="${m.release_field_label_placeholder()}"]`,
  )!;
  Object.getOwnPropertyDescriptor(
    browser.HTMLInputElement.prototype,
    "value",
  )!.set!.call(input, "Submitted");
  input.dispatchEvent(new browser.Event("input", { bubbles: true }));
});
await press(button(m.release_publish_anyway()));
await waitFor(() => calls.length, "the version is published");
assert.deepEqual(calls.splice(0), [
  { experiment: source.experiment.id, label: "Submitted", note: "" },
]);
await waitFor(
  () => drawer().includes("v2 · Submitted"),
  "the new version is listed",
);
await press(
  Array.from(body.querySelectorAll("button")).find(
    (node) =>
      node.textContent === `${m.release_compare_current()} v1 · Mid-term`,
  ),
);
await waitFor(
  () => drawer().includes(m.release_compare_title()),
  "the comparison opens",
);
assert.deepEqual(calls.splice(0), [
  { experiment: source.experiment.id, before: "release-1", after: null },
]);
for (const text of [
  m.result_changed_conditions(),
  m.change_from_to({ before: "v1", after: m.exp_no_version() }),
  m.result_changed_statistics({ count: 1 }),
  m.result_changed_cells({ count: 1 }),
  m.result_change_excluded(),
  "60.0% ± 43.6%",
  "85.0% ± 7.1%",
])
  assert.ok(drawer().includes(text), `the comparison says ${text}`);
await press(button(m.releases_label()));
assert.ok(drawer().includes("v2 · Submitted"));

// A release is looked into where it is listed. Its units may have changed since, so none is a link.
await press(
  Array.from(body.querySelectorAll("button")).find(
    (node) => node.textContent === `${m.release_view()} v1 · Mid-term`,
  ),
);
await waitFor(() => drawer().includes("60.0% ± 43.6%"), "the release opens");
assert.deepEqual(calls.splice(0), [
  { experiment: source.experiment.id, release: "release-1" },
]);
await openEvidence("Sep 2, 2026");
const keptEvidence = () => byRole("dialog").at(-1)!;
await waitFor(() => byRole("dialog").length === 2, "its evidence opens");
assert.deepEqual(calls.splice(0), [
  {
    experiment: source.experiment.id,
    release: "release-1",
    treatment: treatment.id,
    observation: second.id,
  },
]);
for (const text of [
  "v1 · Mid-term",
  m.evidence_unconfirmed({ count: 2 }),
  "A2",
  "5 / 50",
])
  assert.ok(
    keptEvidence().textContent.includes(text),
    `the release says ${text}`,
  );
assert.equal(keptEvidence().querySelectorAll("td a").length, 0);
assert.ok(!keptEvidence().textContent.includes(m.evidence_stale_title()));
await closeEvidence();
await waitFor(() => byRole("dialog").length === 1, "its evidence closes");

// Each unit unfolds to what the release kept behind it: a count by hand, an unclear photo somebody
// confirmed, and a detection nobody did.
const frozenPhotos = [
  {
    ...currentRecords.images[0]!,
    state: "reviewed" as const,
    annotationTally: { germinated: 5 },
    annotationRevisionId: "7d0f3a52-9a3e-4c1e-8f0b-0a7d3c0e9b11",
    dish: { x: 420.2, y: 699.8, radius: 330 },
    unclear: true,
  },
  { ...currentRecords.images[1]!, detectionVersionId: "v1" },
];
const detailed = experimentResult({
  ...currentRecords,
  units: dishes,
  images: frozenPhotos,
});
evidence = (request) =>
  treatmentEvidence(detailed, request, {
    release: released,
    fingerprint: "kept",
  });
await openEvidence("Sep 2, 2026");
await waitFor(() => byRole("dialog").length === 2, "its evidence opens again");
calls.splice(0);
const unfold = async (code: string) => {
  const toggles = () =>
    Array.from(keptEvidence().querySelectorAll("td button[aria-expanded]"));
  assert.equal(toggles().length, dishes.length, "no unit is a dead end");
  const toggle = toggles().find((node) => node.textContent === code)!;
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  await press(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const detail = toggle.closest("tr")!.nextElementSibling!;
  return {
    says: (texts: readonly string[]) => {
      for (const text of texts)
        assert.ok(
          detail.textContent.includes(text),
          `${code} unfolds to ${text}: ${detail.textContent}`,
        );
    },
    photo: detail.querySelector("a")?.getAttribute("href") ?? null,
    preview: detail.querySelector("img")?.getAttribute("src") ?? null,
  };
};
const [byHandOf, foundOf, seenOf] = [
  currentRecords.manualReadings[2]!,
  frozenPhotos[0]!,
  frozenPhotos[1]!,
];
const byHand = await unfold("A1");
byHand.says([
  m.evidence_source_manual({ number: "2" }),
  "Germinated 40",
  "Mei",
  m.evidence_revision({ id: byHandOf.revisionId }),
]);
assert.equal(byHand.photo, null);
const confirmed = await unfold("A2");
confirmed.says([
  m.evidence_annotation(),
  "Ungerminated 0 · Germinated 5",
  m.evidence_revision({ id: foundOf.annotationRevisionId! }),
  m.evidence_dish_circle({ x: "420", y: "700", radius: "330" }),
  m.evidence_excluded(),
  m.experiment_cell_excluded_unclear(),
]);
assert.equal(confirmed.photo, `/img/${foundOf.digest}`);
assert.equal(confirmed.preview, `/img/${foundOf.digest}/preview`);
const detected = await unfold("A3");
detected.says([
  m.workbook_detection(),
  "Germinated 45",
  m.evidence_version({ id: seenOf.detectionVersionId! }),
  m.evidence_dish_none(),
]);
await closeEvidence();
await waitFor(() => byRole("dialog").length === 1, "its evidence closes");
await press(button(m.releases_label()));
assert.ok(drawer().includes("v2 · Submitted"));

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
// An experiment with published releases cannot change its model even with zero observations.
await render(
  <ExperimentDialog
    key="released-model-fixed"
    experiment={source.experiment}
    observations={[]}
    releases={1}
    models={[{ ...source.model, currentVersionId: null }]}
    open
    onClose={() => {}}
  />,
);
const modelSelect = byRole("combobox")[0];
assert.ok(
  modelSelect?.getAttribute("aria-disabled") === "true" ||
    modelSelect?.hasAttribute("disabled"),
  "model picker is disabled when releases > 0 even without observations",
);

const overview = {
  model: source.model,
  experiment: {
    ...source.experiment,
    notes: "Sucrose series",
  },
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
    ...overview.experiment,
    notes: "",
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
  releases: 0,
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

// Counts entered before the measurement changed stay as they are unless someone clears them.
const enteredBefore = (id: string, code: string) => ({
  unit: { id, code },
  photographed: null,
  manual: { ...counted(id, first, { germinated: 6 }), revisionId: `${id}-r1` },
});
const entryOpen = (numeratorClasses: string[]) =>
  render(
    <EnterManualReadingsDialog
      experiment={{
        ...source.experiment,
        measurement: fixedCount(50, numeratorClasses),
      }}
      observation={first}
      treatments={[
        { id: "t", name: "Treated", factor: null, note: "", position: 1 },
      ]}
      entry={{
        treatment: "t",
        rows: [
          enteredBefore("u1", "A1"),
          enteredBefore("u2", "A2"),
          { unit: { id: "u3", code: "A3" }, photographed: null, manual: null },
        ],
      }}
      open
      onClose={() => {}}
    />,
  );
const entered = (unit: string) =>
  body.querySelector(
    `input[aria-label^="${m.manual_readings_field({ unit, class: "" })}"]`,
  ) as InstanceType<typeof browser.HTMLInputElement>;
const rowAction = (label: string) =>
  body.querySelector(`[aria-label="${label}"]`);
const saved = () => (calls.pop() as unknown as { readings: unknown }).readings;
await entryOpen(["ungerminated"]);
assert.equal(entered("A1").value, "");
await typeInto(entered("A3"), "4");
await press(button(m.manual_readings_save()));
assert.deepEqual(
  saved(),
  [{ unit: "u3", tally: { ungerminated: 4 }, expectedRevisionId: null }],
  "the units left alone are neither withdrawn nor in the way",
);
await press(rowAction(m.manual_readings_clear({ unit: "A1" })));
await press(rowAction(m.manual_readings_clear({ unit: "A2" })));
assert.ok(entered("A2").disabled);
await press(rowAction(m.manual_readings_keep({ unit: "A2" })));
assert.ok(!entered("A2").disabled);
assert.equal(rowAction(m.manual_readings_clear({ unit: "A3" })), null);
await press(button(m.manual_readings_save()));
assert.deepEqual(saved(), [
  { unit: "u3", tally: { ungerminated: 4 }, expectedRevisionId: null },
  { unit: "u1", tally: null, expectedRevisionId: "u1-r1" },
]);
await render(null);

// Withdrawing a count is about the count in view. Someone moves the unit to another treatment and
// counts it again; reading that treatment must not turn the draft against their count.
const [here, there] = ["Here", "There"].map((name, index) => ({
  id: name,
  name,
  factor: null,
  note: "",
  position: index + 1,
}));
const seen = enteredBefore("u1", "A1");
const theirs = {
  ...seen,
  manual: { ...seen.manual, revisionId: "u1-r2", tally: { germinated: 9 } },
};
await render(
  <EnterManualReadingsDialog
    experiment={{
      ...source.experiment,
      measurement: fixedCount(50, ["germinated"]),
    }}
    observation={first}
    treatments={[here!, there!]}
    entry={{ treatment: here!.id, rows: [seen, enteredBefore("u2", "A2")] }}
    open
    onClose={() => {}}
  />,
);
await press(rowAction(m.manual_readings_clear({ unit: "A1" })));
entryRows = [theirs];
await press(byRole("combobox")[0]);
await press(
  await waitFor(
    () =>
      byRole("option").find((option) => option.textContent?.includes("There")),
    "the treatments to enter counts for",
  ),
);
await waitFor(
  () => body.textContent?.includes(m.manual_readings_changed({ units: "A1" })),
  "the form says whose count changed",
);
assert.equal(entered("A1").value, "", "the draft still stands");
assert.equal(
  button(m.manual_readings_save())?.disabled,
  true,
  "saving is disabled while a loaded unit's revision drifted",
);
await press(
  await waitFor(
    () => button(m.manual_readings_load_latest()),
    "the form offers the latest counts",
  ),
);
await waitFor(
  () => entered("A1").value === "9",
  "the unit starts over from their count",
);
assert.ok(
  !body.textContent?.includes(m.manual_readings_changed({ units: "A1" })),
);
assert.equal(
  button(m.manual_readings_save())?.disabled,
  false,
  "saving is re-enabled after loading latest counts",
);
await render(null);

// An archived experiment whose three days each counted other classes: 10, then 5, then 5.
const legacyDays = [
  {
    ...observation(1),
    numeratorClasses: ["ungerminated", "germinated", "dead"],
  },
  { ...observation(2), numeratorClasses: ["germinated", "dead"] },
  { ...observation(3), numeratorClasses: ["germinated"] },
];
// Each day says what it counted, the last one too, which counted what the measurement says.
await render(
  <TreatmentSummary
    experiment={{
      ...source.experiment,
      measurement: measuredDay(["germinated"], ["ungerminated", "germinated"]),
    }}
    treatments={[treatment]}
    observations={legacyDays}
    fingerprint="legacy"
    summary={{
      rateKind: "rate",
      unrated: [],
      cells: legacyDays.map((day, index) => ({
        treatment: treatment.id,
        observation: day.id,
        count: { n: 1, mean: 5, sd: null, se: null },
        rate: null,
        // Pre-hydrated change between days counting different classes must not render.
        compositionChange: {
          count:
            index === 1
              ? { previousObservation: legacyDays[0]!.id, left: 1, joined: 0 }
              : null,
          rate: null,
        },
      })),
    }}
    empty={null}
  />,
);
assert.deepEqual(
  Array.from(
    body.querySelectorAll("table thead tr:first-child th"),
    (head) => head.textContent,
  ).slice(1),
  [
    ["Sep 1, 2026", "Ungerminated, Germinated, and Dead"],
    ["Sep 2, 2026", "Germinated and Dead"],
    ["Sep 3, 2026", "Germinated"],
  ].map(
    ([day, classes]) =>
      `${day}${m.measurement_counted_classes({ classes: classes! })}`,
  ),
);
assert.equal(
  body.querySelectorAll(
    `table [aria-label="${m.composition_changed({
      day: "Sep 1, 2026",
      left: "1",
      joined: "0",
    })}"]`,
  ).length,
  0,
  "non-comparable days never show a composition change mark",
);
await render(null);
const legacyCounts = [10, 5, 5];
const legacyComparison = (from: number, to: number) =>
  render(
    <DayCountsSection
      experiment={{
        modelId: source.model.id,
        measurement: measuredDay(
          ["germinated"],
          ["ungerminated", "germinated"],
        ),
      }}
      observations={legacyDays}
      reference={{ observation: legacyDays[from]!, image: null, manual: null }}
      inView={{ observation: legacyDays[to]!, image: null, manual: null }}
      analysis={(day) => ({
        reading: {
          count: legacyCounts[legacyDays.indexOf(day.observation as never)]!,
          source: "review",
        },
        unfoundClasses: [],
        exclusion: null,
        denominator: null,
        rate: null,
        countDrop: null,
      })}
    />,
  );
for (const [from, to] of [
  [0, 1],
  [1, 2],
] as const) {
  await legacyComparison(from, to);
  assert.ok(
    !body.textContent?.includes(m.change_label()),
    "days that counted different classes have no change between them",
  );
}
assert.ok(
  body.textContent?.includes(
    m.measurement_counted_classes({ classes: "Germinated and Dead" }),
  ),
  "the day that counted other classes says which",
);
assert.ok(
  body.textContent?.includes(
    m.measurement_counted_classes({ classes: "Germinated" }),
  ),
  "and so does the day that counted what the measurement says",
);
legacyDays[1] = { ...legacyDays[1]!, numeratorClasses: ["germinated"] };
await legacyComparison(1, 2);
assert.ok(body.textContent?.includes(m.change_label()));
// Where every day counts what the measurement says, that is said once, and under no day.
legacyDays[0] = { ...legacyDays[0]!, numeratorClasses: ["germinated"] };
await legacyComparison(1, 2);
assert.ok(
  !body.textContent?.includes(
    m.measurement_counted_classes({ classes: "Germinated" }),
  ),
);

// Two photos of a dish line up on it, however each was taken.
for (const [side, extent] of [
  ["clientWidth", 600],
  ["clientHeight", 400],
] as const) {
  Object.defineProperty(browser.HTMLElement.prototype, side, {
    configurable: true,
    get: () => extent,
  });
}
const near = { x: 2300, y: 1400, radius: 1250 };
const far = { x: 420, y: 700, radius: 330 };
const compared = (dishes: [typeof near, typeof far | null]) =>
  render(
    <DayComparison
      reference={{
        observation: first,
        manual: null,
        image: { ...photo, width: 4000, height: 3000, dish: dishes[0] },
      }}
      inView={{
        observation: second,
        manual: null,
        image: { ...photo, width: 1600, height: 1200, dish: dishes[1] },
      }}
      observations={[]}
      pending={false}
      onReferenceChange={() => {}}
      onInViewChange={() => {}}
    />,
  );
/** Center and size on screen of the dish in both photos. */
const dishesShown = () =>
  Array.from(body.querySelectorAll('[style*="scale("]')).map(
    (element, index) => {
      const [x, y, scale] = element
        .getAttribute("style")!
        .match(/transform:[^;]*/)![0]
        .match(/-?[\d.]+/g)!
        .map(Number) as [number, number, number];
      const dish = index === 0 ? near : far;
      return [x + dish.x * scale, y + dish.y * scale, dish.radius * scale].map(
        (value) => Math.round(value),
      );
    },
  );
const align = () =>
  body.querySelector(`[aria-label="${m.unit_compare_align_dish()}"]`);
await compared([near, far]);
assert.equal(align()?.getAttribute("aria-pressed"), "true");
assert.deepEqual(dishesShown(), [
  [300, 200, 200],
  [300, 200, 200],
]);
await press(body.querySelector(`[aria-label="${m.viewport_zoom_in()}"]`));
assert.deepEqual(dishesShown(), [
  [300, 200, 250],
  [300, 200, 250],
]);
await press(align());
assert.equal(align()?.getAttribute("aria-pressed"), "false");
const [nearShown, farShown] = dishesShown();
assert.notDeepEqual(nearShown, farShown);
// Without a dish in both, the whole photos are compared. A place in the dish is another one in the
// photo, so what was zoomed into on one day is not carried into the coordinates of the next.
await press(align());
await press(body.querySelector(`[aria-label="${m.viewport_zoom_in()}"]`));
await compared([near, null]);
assert.equal(align(), null);
assert.deepEqual(dishesShown()[0], nearShown);
await press(body.querySelector(`[aria-label="${m.viewport_zoom_in()}"]`));
assert.notDeepEqual(dishesShown()[0], nearShown);
await compared([near, far]);
assert.deepEqual(dishesShown(), [
  [300, 200, 200],
  [300, 200, 200],
]);

await unmount();
console.log("Experiment workflow controls passed");
