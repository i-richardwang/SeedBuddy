import assert from "node:assert/strict";

import { mock } from "bun:test";
import { cloneElement, type ReactElement, type ReactNode } from "react";

import type { UnitDetail } from "../src/domain/experiments/read-model";
import {
  counted,
  event,
  observation,
  photograph,
  records,
} from "../src/domain/experiments/testing";
import { m } from "../src/paraglide/messages";
import { body, button, byRole, press, render, unmount, waitFor } from "./dom";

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
const router = {
  state: { isLoading: false },
  invalidate: async () => {},
  preloadRoute: async () => [],
  navigate: async (target: unknown) => {
    navigation = target;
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
  }) => <a href={params?.unit ?? "/"}>{children}</a>,
}));
mock.module("../src/functions/photos", () => ({
  getInboxPhotos: async () => [],
}));
const calls: unknown[] = [];
const functions = await import("../src/functions/experiments");
mock.module("../src/functions/experiments", () => ({
  ...functions,
  updateManualReadings: async ({ data }: { data: unknown }) => {
    calls.push(data);
    return [];
  },
  unarchiveExperiment: async ({ data }: { data: unknown }) => {
    calls.push(data);
  },
}));
let polling = false;
const refresh = await import("../src/ui/hooks/useRouteRefresh");
mock.module("../src/ui/hooks/useRouteRefresh", () => ({
  ...refresh,
  useRouteRefresh: (_ms: number, enabled: boolean) => {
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
    context: { alert: ReactNode; facts: ReactNode };
  }) => (
    <>
      {context.alert !== undefined && (
        <div data-image-alerts>{context.alert}</div>
      )}
      <dl>{context.facts}</dl>
    </>
  ),
}));
const { UnitWorkbench } =
  await import("../src/features/experiments/UnitWorkbench");
const { ExperimentMenu } =
  await import("../src/features/experiments/ExperimentMenu");
const { ObservationDialog } =
  await import("../src/features/experiments/ObservationDialog");
const { ExperimentsTable, experimentSearchText } =
  await import("../src/features/experiments/ExperimentsTable");
const { RecordCultureEventDialog } =
  await import("../src/features/experiments/RecordCultureEventDialog");
const { TreatmentSummary } =
  await import("../src/features/experiments/TreatmentSummary");
const source = records();
const first = observation(1, ["germinated"]);
const second = observation(2, ["germinated"]);
const unit = {
  id: "unit",
  code: "A1",
  treatment: "treatment",
  events: [],
  baseline: null,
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
// Stale manual count and unclear exclusion both offer direct manual count actions.
const staleDay = observation(1, ["ungerminated", "germinated"]);
await show({
  ...series,
  observations: [
    {
      observation: staleDay,
      image: { ...photo, unclear: true },
      manual,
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
assert.ok(button(m.observation_menu_manual_readings()));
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
assert.equal(button(m.observation_menu_manual_readings()), undefined);
assert.ok(body.textContent.includes(treatment.name));

const archived = {
  ...source.experiment,
  archivedAt: manual.recordedAt,
  pinnedVersionId: "old",
};
await render(
  <ExperimentMenu
    experiment={archived}
    modelFixed
    hasRecords
    models={[]}
    versions={[{ id: "old" }]}
    defaultVersionId="new"
  />,
);
await press(body.querySelector('button[aria-haspopup="menu"]'));
assert.deepEqual(
  byRole("menuitem").map((item) => item.textContent),
  [m.experiment_export(), m.exp_reopen()],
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
    modelFixed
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

const other = { ...treatment, id: "other", name: "Second", position: 2 };
const counts = { n: 1, mean: 19, sd: null, se: null };
await render(
  <TreatmentSummary
    experiment={source.experiment.id}
    modelId={source.model.id}
    treatments={[treatment, other]}
    observations={[first, second]}
    summary={{
      first: first.id,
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
await render(
  <ObservationDialog
    experiment={series.experiment.id}
    model={source.model}
    inoculatedOn={source.experiment.inoculatedOn}
    observation={{
      ...first,
      photographed: 0,
      available: 1,
      vacant: 1,
      manualCoverage: first.countedClasses,
    }}
    observations={[first, second]}
    open
    onClose={() => {}}
  />,
);
assert.ok(!body.textContent.includes(m.observation_manual_incomplete()));
const label = Array.from(body.querySelectorAll("label")).find(
  (node) => node.textContent === "Ungerminated",
);
await press(label);
assert.ok(body.textContent.includes(m.observation_manual_incomplete()));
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
await render(
  <ExperimentsTable
    experiments={[overview, newer, archivedOverview]}
    empty={null}
  />,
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
await unmount();
console.log("Experiment workflow controls passed");
