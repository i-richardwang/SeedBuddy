import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act } from "react";

import { observation } from "../src/domain/experiments/testing";
import {
  DEFAULT_MODEL_ANNOTATION,
  type Model,
} from "../src/domain/models/schema";
import { body, browser, button, press, render, unmount, waitFor } from "./dom";

mock.module("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
}));
let checking = Promise.withResolvers<[]>();
const writes: unknown[] = [];
mock.module("../src/functions/photos", () => ({
  getInboxPhotos: async () => [],
}));
mock.module("../src/functions/experiments", () => ({
  getPlacedPhotos: () => checking.promise,
  getPhotoSlots: async () => null,
  updateObservationImages: async (request: unknown) => {
    writes.push(request);
  },
  createObservation: async (request: unknown) => {
    writes.push(request);
  },
}));
const { AddPhotosDialog } =
  await import("../src/features/experiments/AddPhotosDialog");
const { RecordObservationDialog } =
  await import("../src/features/experiments/RecordObservationDialog");
const { m } = await import("../src/paraglide/messages");
const placing = {
  slots: { units: [{ id: "unit", code: "A1", leftOn: null }], taken: [] },
  inbox: [
    {
      digest: "a".repeat(64),
      filename: "A1.jpg",
      width: 100,
      height: 80,
      bytes: 100,
      dishStatus: "absent" as const,
      addedAt: "2026-09-01T00:00:00Z",
    },
  ],
};
const model: Model = {
  annotation: DEFAULT_MODEL_ANNOTATION,
  id: "seeds",
  name: "Seeds",
  classes: ["seed"],
  countedClasses: ["seed"],
  area: "image",
};

for (const kind of ["record", "add"] as const) {
  checking = Promise.withResolvers<[]>();
  const baseline = writes.length;
  await render(
    kind === "add" ? (
      <AddPhotosDialog
        experiment="experiment"
        observation={observation(1)}
        placing={placing}
        open
        onClose={() => {}}
      />
    ) : (
      <RecordObservationDialog
        experiment="experiment"
        inoculatedOn="2026-09-01"
        model={model}
        observations={[]}
        placing={placing}
        open
        onClose={() => {}}
      />
    ),
  );
  await press(button(m.inbox_choose()));
  await press(
    await waitFor(() => button(m.ui_table_select_all()), "inbox opens"),
  );
  await press(button(m.inbox_take_all({ count: 1 })));
  const form = body.querySelector("form")!;
  const submit = () =>
    act(async () => {
      form.dispatchEvent(
        new browser.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
  const disabled = () =>
    body.querySelector(`button[form="${form.id}"]`)?.hasAttribute("disabled");
  assert.equal(disabled(), true);
  await submit();
  assert.equal(writes.length, baseline);
  await act(async () => checking.resolve([]));
  assert.equal(disabled(), false);
  await submit();
  assert.equal(writes.length, baseline + 1);
  assert.deepEqual(
    (writes.at(-1) as { data: { images: unknown[] } }).data.images,
    [{ unit: "unit", digest: "a".repeat(64), filename: "A1.jpg" }],
  );
  await render(null);
}
await unmount();
console.log("inbox submission is gated");
