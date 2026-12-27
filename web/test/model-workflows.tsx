import assert from "node:assert/strict";

import { mock } from "bun:test";
import type { ReactNode } from "react";

import type { FollowingExperiment } from "../src/domain/experiments/version-preview";
import { SEED_DETECTOR } from "../src/domain/models/builtins";
import { compareVersions } from "../src/domain/models/comparison";
import type { VersionOverview } from "../src/domain/models/read-model";
import type { ModelVersion } from "../src/domain/models/schema";
import { STANDARD_RECIPE } from "../src/domain/training/recipes";
import { m } from "../src/paraglide/messages";
import { body, button, byRole, press, render, unmount, waitFor } from "./dom";

const routerModule = await import("@tanstack/react-router");
const router = { invalidate: async () => {}, state: { isLoading: false } };
mock.module("@tanstack/react-router", () => ({
  ...routerModule,
  useRouter: () => router,
  Link: ({ children, search }: { children?: ReactNode; search?: unknown }) => (
    <a href="/models" data-search={JSON.stringify(search)}>
      {children}
    </a>
  ),
}));
let receipt: string | undefined;
let cancelled: unknown;
mock.module("../src/functions/changesets", () => ({
  acceptClearSuggestions: async () => ({ accepted: 3, skipped: 2 }),
  cancelReviewRun: async ({ data }: { data: unknown }) => {
    cancelled = data;
  },
  revertChangeset: async () => {},
}));
mock.module("../src/ui/kit/Toast", () => ({
  toast: {
    success: (message: string) => {
      receipt = message;
    },
  },
}));
const { ModelReview } = await import("../src/features/models/ModelReview");
const { ModalHost } = await import("../src/ui/kit/Modal");
await render(
  <>
    <ModelReview
      model={SEED_DETECTOR}
      activeRuns={[
        {
          id: "active-run",
          digest: "b".repeat(64),
          filename: "active.jpg",
          updatedAt: "2026-01-01T00:00:00Z",
          completed: 1,
          total: 3,
        },
      ]}
      task={null}
      tasks={[]}
      images={[
        {
          digest: "a".repeat(64),
          filename: "trial.jpg",
          state: "unread",
          pendingAiCount: 2,
          needsCheck: 1,
          validation: false,
          hasPendingAi: true,
          hasPendingScan: false,
        },
      ]}
    />
    <ModalHost />
  </>,
);
assert.ok(body.textContent.includes("active.jpg"));
await press(button(m.ai_run_cancel()));
const confirmCancel = Array.from(
  byRole("dialog").at(-1)!.querySelectorAll("button"),
).find((b) => b.textContent === m.ai_run_cancel());
await press(confirmCancel);
await waitFor(() => byRole("dialog").length === 0, "cancel dialog closes");
assert.deepEqual(cancelled, {
  runId: "active-run",
  ref: { modelId: SEED_DETECTOR.id, digest: "b".repeat(64) },
});
const start = Array.from(body.querySelectorAll("a")).find(
  (link) => link.textContent === m.ai_start_review(),
);
assert.deepEqual(JSON.parse(start!.dataset.search!), { queue: "pending" });
await press(button(m.ai_accept_clear()));
await press(
  Array.from(byRole("dialog").at(-1)!.querySelectorAll("button")).find(
    (b) => b.textContent === m.ai_accept_clear(),
  ),
);
await waitFor(
  () => byRole("dialog").length === 0,
  "accept-clear dialog closes",
);
assert.equal(receipt, m.ai_bulk_result({ accepted: 3, skipped: 2 }));

// Empty clear scan enables Accept clear; non-clear scan and reviewed-image scan keep it disabled.
const renderReviewImages = (
  images: {
    digest: string;
    filename: string;
    state: "reviewed" | "draft" | "detected" | "unread";
    pendingAiCount: number;
    needsCheck: number;
    validation: boolean;
    hasPendingAi: boolean;
    hasPendingScan: boolean;
  }[],
) =>
  render(
    <>
      <ModelReview
        model={SEED_DETECTOR}
        activeRuns={[]}
        task={null}
        tasks={[]}
        images={images}
      />
      <ModalHost />
    </>,
  );

await renderReviewImages([
  {
    digest: "c".repeat(64),
    filename: "empty-scan.jpg",
    state: "unread",
    pendingAiCount: 0,
    needsCheck: 0,
    validation: false,
    hasPendingAi: true,
    hasPendingScan: true,
  },
]);
assert.equal(
  button(m.ai_accept_clear())?.disabled,
  false,
  "an empty clear pending scan enables Accept clear",
);

await renderReviewImages([
  {
    digest: "d".repeat(64),
    filename: "flagged-scan.jpg",
    state: "unread",
    pendingAiCount: 10,
    needsCheck: 1,
    validation: false,
    hasPendingAi: true,
    hasPendingScan: true,
  },
]);
assert.equal(
  button(m.ai_accept_clear())?.disabled,
  true,
  "a non-clear atomic pending scan does not enable Accept clear",
);

await renderReviewImages([
  {
    digest: "e".repeat(64),
    filename: "reviewed-scan.jpg",
    state: "reviewed",
    pendingAiCount: 0,
    needsCheck: 0,
    validation: false,
    hasPendingAi: true,
    hasPendingScan: true,
  },
]);
assert.equal(
  button(m.ai_accept_clear())?.disabled,
  true,
  "a pending scan on an already-reviewed image does not enable Accept clear",
);

const { VersionsTable } = await import("../src/features/models/VersionsTable");
const { TrainingRunsTable } =
  await import("../src/features/models/TrainingRunsTable");
const modelId = SEED_DETECTOR.id;
const createdAt = "2026-01-01T00:00:00Z";
const versions: VersionOverview[] = ["first", "second"].map((id) => ({
  current: false,
  comparison: null,
  trainingRunId: "outside-run",
  version: {
    id,
    modelId,
    retiredAt: createdAt,
    createdAt,
    classes: ["seed"],
    source: { kind: "retired", definition: id },
    artifact: null,
  },
}));
await render(
  <>
    <VersionsTable versions={versions} />
    <TrainingRunsTable
      versions={versions}
      training={{ active: null, workers: [] }}
      runs={[
        {
          kind: "offline",
          completed: 2,
          senderId: null,
          senderName: null,
          snapshotArea: null,
          run: {
            id: "outside-run",
            kind: "offline",
            modelId,
            createdAt,
            recipe: STANDARD_RECIPE,
            externalCorpus: {
              snapshotId: null,
              fingerprint: null,
              description: "Winter trial",
            },
          },
        },
      ]}
    />
  </>,
);
const [versionTable, runTable] = body.querySelectorAll("table");
assert.equal(versionTable!.querySelectorAll("tbody tr").length, 2);
assert.equal(runTable!.querySelectorAll("tbody tr").length, 1);
assert.match(runTable!.textContent, /first/);
assert.match(runTable!.textContent, /second/);
assert.ok(versionTable!.textContent.includes(m.version_source_retired()));
assert.ok(!versionTable!.textContent.includes(m.versions_compare()));
mock.module("../src/functions/models", () => ({
  updateCurrentVersion: async () =>
    assert.fail("Retired version cannot be selected"),
}));
const { VersionDialog } = await import("../src/features/models/VersionDialog");
await render(
  <VersionDialog
    model={SEED_DETECTOR}
    version={versions[0]!.version}
    comparison={null}
    trainingRunId={null}
    onClose={() => {}}
  />,
);
const dialog = byRole("dialog")[0]!;
assert.ok(dialog.textContent.includes(m.version_source_retired()));
assert.equal(dialog.querySelector("form"), null);
assert.ok(!dialog.textContent.includes(m.version_dialog_confirm()));

// Before a switch, the experiments it reaches say what their results would do.
const candidate: ModelVersion = {
  id: "candidate",
  modelId: SEED_DETECTOR.id,
  retiredAt: null,
  createdAt,
  classes: SEED_DETECTOR.classes,
  source: {
    kind: "training_run",
    trainingRunId: "run",
    trainingAttempt: 1,
    snapshotId: "snapshot",
  },
  artifact: {
    kind: "ultralytics",
    digest: "c".repeat(64),
    weights: { digest: "d".repeat(64), bytes: 10 },
    inference: {
      confidence: 0.4,
      imageSize: 768,
      maxDetections: 500,
      endToEnd: false,
      area: "image",
    },
    validation: {
      precision: 0.6,
      recall: 0.5,
      map50: 0.8,
      map50To95: 0.4,
      fitness: 0.44,
    },
    training: STANDARD_RECIPE,
  },
};
const impactOf = (followingExperiments: FollowingExperiment[]) =>
  render(
    <VersionDialog
      model={SEED_DETECTOR}
      version={candidate}
      comparison={{
        ...compareVersions(SEED_DETECTOR.classes, "current", []),
        unknownTrainingOverlap: false,
        impact: { followingExperiments, unaffectedExperimentsCount: 0 },
      }}
      trainingRunId={null}
      onClose={() => {}}
    />,
  );
const unmoved = {
  changed: 0,
  lost: 0,
  gained: 0,
  meanShift: 0,
  meansLost: 0,
  meansGained: 0,
};
const following: FollowingExperiment = {
  id: "spring",
  name: "Spring trial",
  coverage: { previewed: 5, total: 8 },
  missingClasses: [],
  preview: {
    rateKind: "rate",
    count: { ...unmoved, changed: 3, gained: 1, meanShift: 1.44 },
    rate: { ...unmoved, changed: 2, lost: 1, meanShift: 0.0321, meansLost: 1 },
  },
};
const shown = () => byRole("dialog")[0]!.textContent;
const line = (measure: string, changes: string[]) =>
  m.version_impact_measure({ measure, changes: changes.join(" · ") });
await impactOf([following]);
for (const text of [
  m.version_impact_photos({ name: "Spring trial", count: 8 }),
  m.version_impact_read({ read: "5", waiting: "3" }),
  line(m.summary_measure_count(), [
    m.version_impact_changed({ count: 3 }),
    m.version_impact_gained({ count: 1 }),
    m.version_impact_shift({ value: "1.4" }),
  ]),
  line(m.summary_measure_rate(), [
    m.version_impact_changed({ count: 2 }),
    m.version_impact_lost({ count: 1 }),
    m.version_impact_shift({ value: m.composition_points({ value: "3.2" }) }),
    m.version_impact_means_lost({ count: 1 }),
  ]),
])
  assert.ok(shown().includes(text), text);

// A shift too small to show reads as no change. No mean left to compare never does.
await impactOf([
  {
    ...following,
    preview: {
      rateKind: "rate",
      count: { ...unmoved, meanShift: 0.0001 },
      rate: { ...unmoved, lost: 4, meanShift: null, meansLost: 2 },
    },
  },
]);
for (const text of [
  line(m.summary_measure_count(), [m.version_impact_unchanged()]),
  line(m.summary_measure_rate(), [
    m.version_impact_lost({ count: 4 }),
    m.version_impact_no_mean(),
    m.version_impact_means_lost({ count: 2 }),
  ]),
])
  assert.ok(shown().includes(text), text);

// With nothing read yet, the dialog says how much would be read again, and which classes it lacks.
await impactOf([
  {
    ...following,
    coverage: { previewed: 0, total: 8 },
    missingClasses: ["ungerminated"],
    preview: null,
  },
]);
assert.ok(shown().includes("Spring trial"));
assert.ok(
  shown().includes(
    m.version_impact_missing_classes({ classes: "Ungerminated" }),
  ),
);
assert.ok(!shown().includes(m.version_impact_unchanged()));
await unmount();
console.log("Model workflows passed");
