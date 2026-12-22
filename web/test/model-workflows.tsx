import assert from "node:assert/strict";

import { mock } from "bun:test";
import type { ReactNode } from "react";

import { SEED_DETECTOR } from "../src/domain/models/builtins";
import type { VersionOverview } from "../src/domain/models/read-model";
import { STANDARD_RECIPE } from "../src/domain/training/recipes";
import { m } from "../src/paraglide/messages";
import { ModalHost } from "../src/ui/kit/Modal";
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
await unmount();
console.log("Model workflows passed");
