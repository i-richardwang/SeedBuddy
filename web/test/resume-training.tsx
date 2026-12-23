import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act } from "react";

import { body, browser, button, render, unmount, waitFor } from "./dom";

const submissions: unknown[] = [];
mock.module("@tanstack/react-router", () => ({
  getRouteApi: () => ({
    useLoaderData: () => ({ user: { id: "member", role: "member" } }),
  }),
  useRouter: () => ({ invalidate: async () => {} }),
}));
mock.module("../src/functions/training", () => ({
  updateTrainingRun: async (value: unknown) => {
    submissions.push(value);
  },
  getTrainingRunStamp: async () => null,
}));
const { ResumeTrainingDialog } =
  await import("../src/features/training/ResumeTrainingDialog");
const { STANDARD_RECIPE } = await import("../src/domain/training/recipes");
const { m } = await import("../src/paraglide/messages");
type Run = import("../src/domain/training/schema").TrainingRun;

const paused: Run = {
  kind: "managed",
  id: "train-run",
  modelId: "model",
  snapshotId: "snapshot",
  createdAt: "2026-08-28T00:00:00.000Z",
  attempt: 2,
  targetWorkerId: "gpu-1",
  lastProgressAt: null,
  checkpoint: { attempt: 2, epoch: 7, workerId: "gpu-1" },
  recipe: STANDARD_RECIPE,
  state: { status: "paused" },
};
const detail = (run: Run, workerId = "gpu-1") => ({
  run,
  workers: [{ workerId, online: true, personal: false, hardware: null }],
});
const submit = () =>
  act(async () => {
    body
      .querySelector("form")!
      .dispatchEvent(
        new browser.Event("submit", { bubbles: true, cancelable: true }),
      );
  });

try {
  await render(
    <ResumeTrainingDialog
      key="paused"
      detail={detail(paused)}
      open
      onClose={() => {}}
    />,
  );
  const saved = button(m.training_resume_from_saved({ epoch: 7 }));
  assert.ok(
    saved?.hasAttribute("data-pressed"),
    "saved progress is the default",
  );
  assert.ok(
    body.textContent?.includes(
      m.training_worker_resume_local({ worker: "gpu-1" }),
    ),
  );
  await submit();
  await act(async () => {
    (button(m.training_resume_from_start()) as unknown as HTMLElement).click();
  });
  await submit();

  // Closing and reopening resets "from start" back to saved progress.
  await render(
    <ResumeTrainingDialog
      key="paused"
      detail={detail(paused)}
      open={false}
      onClose={() => {}}
    />,
  );
  await waitFor(
    () => button(m.training_resume_from_start()) === undefined,
    "the closed resume dialog leaves",
  );
  await render(
    <ResumeTrainingDialog
      key="paused"
      detail={detail(paused)}
      open
      onClose={() => {}}
    />,
  );
  assert.ok(
    button(m.training_resume_from_saved({ epoch: 7 }))?.hasAttribute(
      "data-pressed",
    ),
    "reopening after cancel restores saved progress as default",
  );

  // If the checkpoint worker drops while open, draft reconciles to restart without stale worker ID.
  await render(
    <ResumeTrainingDialog
      key="paused"
      detail={detail(paused, "gpu-2")}
      open
      onClose={() => {}}
    />,
  );
  assert.ok(
    button(m.training_resume_from_saved({ epoch: 7 }))?.hasAttribute(
      "disabled",
    ),
    "dropping the checkpoint worker disables saved progress while open",
  );
  assert.ok(
    button(m.training_resume_from_start())?.hasAttribute("data-pressed"),
    "dropping the checkpoint worker switches selection to restart",
  );
  await submit();

  await render(
    <ResumeTrainingDialog
      key="failed"
      detail={detail({
        ...paused,
        checkpoint: null,
        state: { status: "failed", error: "out of memory" },
      })}
      open
      onClose={() => {}}
    />,
  );
  assert.equal(button(m.training_resume_from_start()), undefined);
  assert.ok(body.textContent?.includes(m.training_resume_no_progress()));
  await submit();

  await render(
    <ResumeTrainingDialog
      key="elsewhere"
      detail={detail(paused, "gpu-2")}
      open
      onClose={() => {}}
    />,
  );
  assert.ok(
    button(m.training_resume_from_saved({ epoch: 7 }))?.hasAttribute(
      "disabled",
    ),
    "progress on a Worker the person is not offered cannot be picked up",
  );
  assert.ok(
    body.textContent?.includes(
      m.training_worker_resume_unavailable({ worker: "gpu-1" }),
    ),
  );
  await submit();

  const resume = (
    restart: boolean,
    targetWorkerId: string | null = "gpu-1",
  ) => ({
    data: {
      model: paused.modelId,
      runId: "train-run",
      attempt: 2,
      control: { action: "resume", targetWorkerId, restart },
    },
  });
  assert.deepEqual(submissions, [
    resume(false),
    resume(true),
    resume(true, null),
    resume(true),
    resume(true, null),
  ]);
  console.log("resuming training behaves");
} finally {
  await unmount();
}
