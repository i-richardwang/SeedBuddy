import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act, createElement, Fragment, type ReactNode } from "react";

import type { Review } from "../src/domain/annotation/readings";
import { body, browser, button, render as renderNode, unmount } from "./dom";

Object.defineProperty(browser.HTMLElement.prototype, "clientWidth", {
  configurable: true,
  get: () => 600,
});
Object.defineProperty(browser.HTMLElement.prototype, "clientHeight", {
  configurable: true,
  get: () => 400,
});
const observations: unknown[] = [];
const disconnections: unknown[] = [];
Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  value: class {
    targets: unknown[] = [];
    observe(target: unknown) {
      this.targets.push(target);
      observations.push(target);
    }
    unobserve() {}
    disconnect() {
      disconnections.push(...this.targets);
    }
  },
});

function Passthrough({ children }: { children?: ReactNode }) {
  return createElement("div", null, children);
}
let invalidateGate: { promise: Promise<void>; release: () => void } | undefined;
mock.module("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
  }: {
    children?: ReactNode;
    to?: string;
    params?: unknown;
    search?: unknown;
  }) =>
    createElement(
      "a",
      {
        "data-to": to,
        "data-params": JSON.stringify(params),
        "data-search": JSON.stringify(search),
      },
      children,
    ),
  useNavigate: () => async () => {},
  useRouter: () => ({
    invalidate: () => invalidateGate?.promise ?? Promise.resolve(),
  }),
  useBlocker: () => ({ status: "idle" }),
}));
mock.module("../src/ui/shell/Shell", () => ({
  ShellActions: Passthrough,
  ShellInspectorToggle: Passthrough,
  ShellTrail: ({ status }: { status?: ReactNode }) =>
    createElement("div", null, status),
  useInspectorFold: () => ({ collapsed: false, onCollapsedChange: () => {} }),
}));
type Save = {
  data: {
    decision: {
      kind: string;
      complete?: boolean;
      settleScanId?: string;
      opIds?: string[];
    };
    instances: unknown[];
    expectedRevisionId: string | null;
  };
};
const pastRevision = crypto.randomUUID();
let saved: Save | undefined;
const savedRevisionId = crypto.randomUUID();
let releaseSave:
  ((status: "saved" | "conflict", remaining?: number) => void) | undefined;
let scan: Save | undefined;
let decision: unknown;
mock.module("../src/functions/review", () => ({
  getAnnotationHistory: async () => [
    {
      id: pastRevision,
      source: "human",
      complete: true,
      createdAt: "2026-09-02T00:00:00Z",
      actorName: "Reviewer",
      addedCount: 0,
      removedCount: 0,
      updatedCount: 0,
      boxCount: 0,
    },
  ],
  getAnnotationRevision: async () => ({ complete: true, instances: [] }),
  restoreAnnotation: async () => {},
  saveAnnotation: (request: Save) => {
    if (request.data.decision.kind === "confirmScan") {
      scan = request;
      return Promise.resolve({
        status: "saved",
        revisionId: savedRevisionId,
        remaining: 0,
        hasPendingScan: false,
      });
    }
    saved = request;
    return new Promise((resolve) => {
      releaseSave = (status, remaining = 0) =>
        resolve({
          status,
          remaining,
          hasPendingScan: false,
          revisionId: savedRevisionId,
        });
    });
  },
}));
mock.module("../src/functions/changesets", () => ({
  rejectScan: async () => ({
    remaining: 0,
    pendingIds: [],
    hasPendingScan: false,
  }),
  updateImageSuggestions: async (request: unknown) => {
    decision = request;
    return {
      appliedCount: 1,
      skippedCount: 0,
      remaining: 0,
      pendingIds: [],
      hasPendingScan: false,
    };
  },
}));
mock.module("../src/functions/images", () => ({
  setImageDishOverride: async () => {},
  resetImageDishOverride: async () => {},
  createUnclearMark: async () => {},
  removeUnclearMark: async () => {},
}));
const { ImageWorkbench } =
  await import("../src/features/annotation/ImageWorkbench");
const { ModalHost } = await import("../src/ui/kit/Modal");
const { SEED_DETECTOR } = await import("../src/domain/models/builtins");
const { m } = await import("../src/paraglide/messages");
const imageSize = { digest: "a".repeat(64), width: 1000, height: 800 };
const existing = {
  id: "box-1",
  class: "ungerminated",
  bbox: { x: 100, y: 100, width: 50, height: 50 },
};
const annotation = {
  schemaVersion: 1 as const,
  image: imageSize,
  instances: [existing],
};
const proposed = {
  ...existing,
  id: "ai-1",
  bbox: { ...existing.bbox, x: 220 },
};
const review: Review = {
  revisionId: crypto.randomUUID(),
  complete: true,
  ref: { digest: imageSize.digest, modelId: SEED_DETECTOR.id },
  filename: "seed.avif",
  width: imageSize.width,
  height: imageSize.height,
  detection: {
    ...annotation,
    producer: {
      modelVersionId: "seed-v1",
      artifactDigest: "c".repeat(64),
      runtime: { fingerprint: "d".repeat(64) },
    },
    instances: [{ ...existing, id: "detected", score: 0.8 }],
  },
  pendingAi: [],
  pendingScan: null,
  validation: false,
  annotation,
  progress: null,
};
const render = (
  reading = review,
  onNext?: () => void,
  compareDetection = false,
) =>
  renderNode(
    createElement(
      Fragment,
      null,
      createElement(ImageWorkbench, {
        title: "Seed",
        model: SEED_DETECTOR,
        review: reading,
        dish: { circle: null, source: "auto", status: "absent" },
        compareDetection,
        unclear: false,
        context: { queue: !!onNext },
        onNext,
      }),
      createElement(ModalHost),
    ),
  );
const click = (label: string) =>
  act(async () => {
    const element = button(label);
    assert.ok(element, label);
    element.click();
  });
const key = (init: Record<string, unknown>, type = "keydown") =>
  act(async () => {
    browser.window.dispatchEvent(
      new browser.KeyboardEvent(type, { bubbles: true, ...init }),
    );
  });
const says = (text: string) => body.textContent?.includes(text) ?? false;

await render();
const image = body.querySelector("img")!;
const surface = image.parentElement! as import("happy-dom").HTMLElement;
const frame = surface.parentElement!;
browser.Element.prototype.setPointerCapture = () => {};
browser.Element.prototype.releasePointerCapture = () => {};
const boxes = () => body.querySelectorAll("[data-instance-id]").length;
const frameObservations = () =>
  observations.filter((target) => target === frame).length;

const pointer = (
  target: { dispatchEvent(event: unknown): unknown },
  type: string,
  x: number,
  y: number,
) =>
  act(async () => {
    target.dispatchEvent(
      new browser.PointerEvent(type, {
        pointerId: 1,
        button: 0,
        clientX: x,
        clientY: y,
        bubbles: true,
      }),
    );
  });
const tapEmpty = async () => {
  const empty = body
    .querySelector("img")!
    .parentElement!.querySelector("svg rect")!;
  await pointer(empty, "pointerdown", 450, 350);
  await pointer(empty, "pointerup", 450, 350);
};

assert.equal(boxes(), 1);
await click(m.dish_adjust());
const ring = surface.querySelector("circle[stroke-dasharray]");
assert.ok(ring, "adjusting framing previews the margin ring");
assert.equal(
  Number(ring.getAttribute("r")),
  Math.min(review.width, review.height) * 0.45 * 1.15,
);
await click(m.ui_cancel());
assert.equal(surface.querySelector("circle[stroke-dasharray]"), null);
await tapEmpty();
assert.equal(boxes(), 1, "locked boxes take no edits");
const unlock = body.querySelector(
  `button[aria-label="${m.annotation_unlock()}"]`,
)!;
await act(async () => (unlock as unknown as { click(): void }).click());
assert.ok(says(m.reviewed_label()));
assert.equal(button(m.save_action()), undefined);
const compareSwitch = body.querySelector('[role="switch"]');
assert.ok(compareSwitch, m.annotation_compare_detection());
await act(async () => (compareSwitch as unknown as { click(): void }).click());
assert.equal(boxes(), 1, "detection appears outside the editable layer");
assert.equal(surface.querySelectorAll("rect[stroke-dasharray]").length, 1);
await key({ key: "Enter" });
assert.equal(saved, undefined, "viewing detection cannot save it");

await render(review, undefined, true);
await render(review, undefined, false);
assert.equal(
  compareSwitch.getAttribute("aria-checked"),
  "false",
  "closing the detection link hides its overlay on the same image",
);
await render(review, undefined, true);
assert.equal(
  compareSwitch.getAttribute("aria-checked"),
  "true",
  "opening a detection link shows its overlay on the same image",
);

const initial = surface.style.transform;
await act(async () => {
  frame.dispatchEvent(
    Object.assign(
      new browser.MouseEvent("wheel", {
        clientX: 200,
        clientY: 120,
        bubbles: true,
      }),
      { deltaY: -300 },
    ),
  );
});
assert.notEqual(surface.style.transform, initial);
await pointer(frame, "pointerdown", 200, 120);
await pointer(frame, "pointermove", 140, 80);
await pointer(frame, "pointerup", 140, 80);
const held = surface.style.transform;
await tapEmpty();
assert.equal(boxes(), 2);
assert.equal(surface.style.transform, held);
const empty = surface.querySelector("svg rect")!;
await pointer(empty, "pointerdown", 120, 90);
await pointer(empty, "pointermove", 160, 130);
await pointer(empty, "pointerup", 160, 130);
assert.equal(
  boxes(),
  3,
  "dragging on empty canvas creates another box with a selection active",
);
await key({ key: "z", ctrlKey: true });
assert.equal(boxes(), 2);
await key({ key: "z", ctrlKey: true });
assert.equal(boxes(), 1);
await tapEmpty();
await key({ key: "s", ctrlKey: true });
assert.equal(button(m.save_action())?.getAttribute("aria-busy"), "true");
assert.deepEqual(saved!.data.expectedRevisionId, review.revisionId);
assert.equal(saved!.data.decision.complete, false);
await act(async () => releaseSave?.("conflict"));
assert.ok(says(m.annotation_conflict()));
assert.equal(boxes(), 2, "conflicting edits survive until reload");
await click(m.annotation_reload());
assert.equal(boxes(), 1);
assert.equal(surface.style.transform, held);
assert.equal(frameObservations(), 1);
assert.equal(disconnections.filter((target) => target === frame).length, 0);

const changesetId = crypto.randomUUID();
const suggestion = {
  id: crypto.randomUUID(),
  changesetId,
  changesetTitle: "Check boxes",
  fullScan: false,
  conflict: null,
  createdAt: "2026-12-01T00:00:00Z",
  op: {
    type: "add" as const,
    box: proposed,
    uncertain: true,
    reason: "Faint outline",
  },
  delta: { before: [], after: [proposed] },
};
const updateSuggestion = {
  id: crypto.randomUUID(),
  changesetId,
  changesetTitle: "Check boxes",
  fullScan: false,
  conflict: null,
  createdAt: "2026-12-01T00:00:00Z",
  op: {
    type: "update" as const,
    boxId: existing.id,
    class: SEED_DETECTOR.classes[0],
  },
  delta: {
    before: [existing],
    after: [{ ...existing, class: SEED_DETECTOR.classes[0] }],
  },
};
await render({
  ...review,
  pendingAi: [updateSuggestion],
});
await click(m.batch_update_class());
const hiddenBox = surface.querySelector(`[data-instance-id="${existing.id}"]`);
assert.equal(
  hiddenBox?.getAttribute("opacity"),
  "0",
  "focused calibration hides prior box visually while keeping its hit target",
);
const hitTarget = hiddenBox?.querySelector("rect");
assert.ok(hitTarget);
await act(async () => {
  hitTarget.dispatchEvent(
    new browser.PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: 110,
      clientY: 110,
    }),
  );
});
await act(async () => {
  hitTarget.dispatchEvent(
    new browser.PointerEvent("pointerup", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: 110,
      clientY: 110,
    }),
  );
});
assert.equal(
  boxes(),
  1,
  "clicking a focused calibration box selects it instead of adding a duplicate box",
);
assert.equal(says(m.ai_hold_before()), false);

await render({ ...review, pendingAi: [suggestion] });
assert.equal(
  body.querySelector("img"),
  image,
  "review stays on the same viewport",
);
assert.ok(says(suggestion.op.reason));
await click(m.batch_add());
assert.ok(surface.querySelector('rect[stroke="var(--color-success)"]'));
await key({ key: "v" });
assert.equal(
  surface.querySelector('rect[stroke="var(--color-success)"]'),
  null,
);
await key({ key: "v" }, "keyup");
assert.ok(surface.querySelector('rect[stroke="var(--color-success)"]'));
await key({ key: "Escape" });
assert.equal(says(m.ai_hold_before()), false, "Escape closes suggestion focus");
await click(m.batch_add());
await key({ key: "1" });
assert.deepEqual(decision, {
  data: {
    ref: review.ref,
    kind: "apply",
    scope: "focused",
    ids: [suggestion.id],
    expectedRevisionId: review.revisionId,
    reclassify: SEED_DETECTOR.classes[0],
  },
});

await render({
  ...review,
  revisionId: null,
  annotation: null,
  complete: false,
  pendingScan: {
    changesetId: changesetId,
    initial: true,
    instances: [proposed],
  },
  pendingAi: [{ ...suggestion, fullScan: true }],
});
assert.equal(boxes(), 1, "initial AI scan boxes are directly editable");
assert.ok(says(m.annotation_ai_checks()));
await tapEmpty();
assert.equal(boxes(), 2);
await click(m.annotation_save_draft());
assert.ok(
  says(m.ai_scan_draft_conversion()),
  "saving a pending scan as draft warns before converting it",
);
await act(async () => {
  const confirmButton = Array.from(
    body.querySelectorAll('[role="dialog"] button'),
  ).find((element) => element.textContent === m.annotation_save_draft());
  assert.ok(confirmButton, "draft conversion confirmation button");
  (confirmButton as unknown as { click(): void }).click();
});
assert.equal(
  saved!.data.decision.settleScanId,
  changesetId,
  "saving a scan as draft settles that scan",
);
await act(async () => releaseSave?.("saved"));

const redrawId = crypto.randomUUID();
const redrawOp = {
  ...suggestion,
  id: crypto.randomUUID(),
  changesetId: redrawId,
  fullScan: true,
};
await render({
  ...review,
  pendingScan: {
    changesetId: redrawId,
    initial: false,
    instances: [existing, proposed],
  },
  pendingAi: [redrawOp, suggestion],
});
assert.equal(boxes(), 2);
// Mid-drag switch to compare mode (V) cancels the drag without clobbering the redraw draft.
const draggedBox = surface.querySelector(
  `[data-instance-id="${existing.id}"] rect`,
)!;
await pointer(draggedBox, "pointerdown", 120, 120);
const selectedX = Number(draggedBox.getAttribute("x"));
await pointer(draggedBox, "pointermove", 200, 180);
await key({ key: "v" });
assert.equal(boxes(), 1, "V shows the canonical boxes");
await pointer(draggedBox, "pointerup", 200, 180);
const inspectorCount = () =>
  body.querySelector(".ui-statistic-hero-value")?.textContent;
assert.equal(inspectorCount(), "1");
assert.ok(button(m.ai_adopt_confirm())?.disabled);
assert.ok(button(m.ai_reject_redraw())?.disabled);
const priorConfirmation = scan,
  priorSave = saved;
await key({ key: "Enter" });
await key({ key: "s", ctrlKey: true });
assert.equal(scan, priorConfirmation);
assert.equal(saved, priorSave);
await key({ key: "v" }, "keyup");
assert.equal(boxes(), 2);
assert.equal(
  Number(
    surface
      .querySelector(`[data-instance-id="${existing.id}"] rect`)!
      .getAttribute("x"),
  ),
  selectedX,
  "releasing pointer while comparing does not move the box in the redraw draft",
);
// lostpointercapture also cancels an active drag gesture cleanly.
const redrawBox = surface.querySelector(
  `[data-instance-id="${existing.id}"] rect`,
)!;
await pointer(redrawBox, "pointerdown", 120, 120);
await pointer(redrawBox, "pointermove", 180, 160);
await pointer(redrawBox, "lostpointercapture", 180, 160);
await pointer(redrawBox, "pointerup", 180, 160);
assert.equal(
  Number(
    surface
      .querySelector(`[data-instance-id="${existing.id}"] rect`)!
      .getAttribute("x"),
  ),
  selectedX,
  "lostpointercapture clears the drag gesture without committing a move",
);
assert.equal(inspectorCount(), "2");
assert.equal(button(m.ai_adopt_confirm())?.disabled, false);
assert.ok(button(m.ai_reject_redraw()));
assert.equal(button(m.ai_accept_image()), undefined);
await tapEmpty();
await key({ key: "Enter" });
assert.equal(scan?.data.instances.length, 3);
assert.deepEqual(scan?.data.decision.opIds, [redrawOp.id]);

await render({
  ...review,
  pendingScan: { changesetId: redrawId, initial: false, instances: null },
  pendingAi: [redrawOp],
});
assert.ok(says(m.ai_scan_conflict()));
assert.equal(button(m.ai_adopt_confirm())?.disabled, true);
assert.equal(button(m.ai_reject_redraw())?.disabled, false);

const secondScanId = crypto.randomUUID();
await render({
  ...review,
  revisionId: null,
  annotation: null,
  complete: false,
  pendingScan: {
    changesetId: secondScanId,
    initial: true,
    instances: [proposed],
  },
  pendingAi: [{ ...suggestion, changesetId: secondScanId, fullScan: true }],
});
await tapEmpty();
assert.equal(boxes(), 2);
await key({ key: "Enter" });
assert.equal(
  scan!.data.instances.length,
  2,
  "confirmation sends the final canvas",
);
assert.equal(scan!.data.expectedRevisionId, null);

const draft: Review = {
  ...review,
  revisionId: crypto.randomUUID(),
  complete: false,
  annotation: { ...annotation, instances: [] },
};
let advances = 0;
await render({ ...draft, pendingAi: [suggestion] }, () => {
  advances++;
});
assert.equal(boxes(), 0);
await key({ key: "s", ctrlKey: true });
assert.equal(
  saved!.data.decision.complete,
  false,
  "Mod+S saves a draft without confirming",
);
await act(async () => releaseSave?.("saved", 1));
assert.equal(
  advances,
  0,
  "confirmation keeps the unresolved calibration on screen",
);
await key({ key: "Enter" });
assert.equal(
  saved!.data.expectedRevisionId,
  savedRevisionId,
  "a subsequent save uses the committed revision",
);
await act(async () => releaseSave?.("saved"));
assert.equal(
  advances,
  1,
  "confirmation advances after the last suggestion is settled",
);

await render({ ...draft, revisionId: null, annotation: null });
await click(m.annotation_load_detection());
assert.equal(boxes(), 1);
await key({ key: "Enter" });
assert.equal(saved!.data.decision.complete, true);
assert.deepEqual(saved!.data.instances, [{ ...existing, id: "detected" }]);
await act(async () => releaseSave?.("saved"));

// Post-save router.invalidate() keeps commit controls disabled until refresh settles.
await render({ ...draft });
await tapEmpty();
let releaseRefresh!: () => void;
const pendingRefresh = new Promise<void>((resolve) => {
  releaseRefresh = resolve;
});
invalidateGate = { promise: pendingRefresh, release: releaseRefresh };
await key({ key: "Enter" });
await act(async () => releaseSave?.("saved"));
assert.equal(
  button(m.annotation_save_confirm())?.disabled,
  true,
  "commit button stays disabled during post-save invalidation",
);
const savesBeforeEnter = saved;
await key({ key: "Enter" });
assert.equal(saved, savesBeforeEnter, "Enter is ignored during invalidation");
await act(async () => {
  invalidateGate?.release();
  await pendingRefresh;
});
invalidateGate = undefined;

// Non-dirty disabled state (e.g. adjusting dish circle) disables suggestion actions without blaming unsaved edits.
await render({ ...review, pendingAi: [suggestion] });
assert.equal(button(m.ai_accept_image())?.disabled, false);
assert.equal(says(m.ai_save_edits_first()), false);
await click(m.dish_adjust());
assert.equal(button(m.ai_accept_image())?.disabled, true);
assert.equal(says(m.ai_save_edits_first()), false);
await click(m.ui_cancel());
assert.equal(button(m.ai_accept_image())?.disabled, false);

await render(review);
await act(async () => {
  (
    body.querySelector(
      `button[aria-label="${m.annotation_history()}"]`,
    ) as unknown as { click(): void }
  ).click();
});
assert.equal(button(m.annotation_load_detection())?.disabled, true);
await click(m.history_preview());
assert.equal(boxes(), 0);
assert.ok(says(m.history_preview_banner()));
await key({ key: "s", ctrlKey: true });
await click(m.history_preview_exit());
assert.equal(boxes(), 1);

await unmount();
console.log("The image page retains one viewport");
