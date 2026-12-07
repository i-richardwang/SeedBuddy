import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act } from "react";

import { observation } from "../src/domain/experiments/testing";
import {
  DEFAULT_MODEL_ANNOTATION,
  type Model,
} from "../src/domain/models/schema";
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

mock.module("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
}));
let checking = Promise.withResolvers<[]>();
const writes: unknown[] = [];
mock.module("../src/functions/photos", () => ({
  getInboxPhotos: async () => singlePhotos,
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
const firstPhoto = placing.inbox[0]!;
const singlePhotos = [
  firstPhoto,
  { ...firstPhoto, digest: "b".repeat(64), filename: "B1.jpg" },
];
const model: Model = {
  annotation: DEFAULT_MODEL_ANNOTATION,
  id: "seeds",
  name: "Seeds",
  classes: ["seed"],
  countedClasses: ["seed"],
  area: "image",
};

if (process.argv[2] === "single") {
  const { UnitPhotoDialog } =
    await import("../src/features/experiments/UnitPhotoDialog");
  await render(
    <UnitPhotoDialog
      experiment="experiment"
      observation="day"
      unit="unit"
      open
      onClose={() => {}}
    />,
  );
  await press(
    byRole("tab").find((tab) => tab.textContent?.startsWith(m.photos_label())),
  );
  const rows = await waitFor(() => {
    const radios = Array.from(body.querySelectorAll("input")).filter(
      (input) => input.type === "radio",
    );
    return radios.length === 2 && radios;
  }, "both single-choice photos load");
  const [first, second] = rows;
  assert.ok(first && second);
  assert.ok(first.name && first.name === second.name);
  await press(first.closest("label"));
  assert.equal(first.checked, true);
  await press(second.closest("label"));
  await press(second.closest("label"));
  assert.equal(first.checked, false);
  assert.equal(second.checked, true);
  await press(body.querySelector("button[form]"));
  assert.deepEqual(writes, [
    {
      data: {
        experiment: "experiment",
        observation: "day",
        images: [{ unit: "unit", digest: "b".repeat(64), filename: "B1.jpg" }],
      },
    },
  ]);
  console.log("single photo assignment uses the selected radio");
} else {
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
    const inboxTab = byRole("tab").find((tab) =>
      tab.textContent?.startsWith(m.photos_label()),
    );
    assert.equal(
      inboxTab?.textContent,
      `${m.photos_label()}1`,
      "the inbox tab counts the photos the dialog loaded",
    );
    await press(inboxTab);
    await press(
      await waitFor(() => button(m.ui_table_select_all()), "inbox tab opens"),
    );
    assert.equal(
      byRole("checkbox")[0]?.getAttribute("aria-checked"),
      "true",
      "selecting a photo takes it on hand",
    );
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
  console.log("inbox submission is gated");
}
await unmount();
