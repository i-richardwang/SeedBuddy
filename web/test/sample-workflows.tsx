import assert from "node:assert/strict";

import { mock } from "bun:test";
import { type ReactNode, useState } from "react";

import type { SampleFilters } from "../src/domain/corpus/filters";
import type { SampleOverview } from "../src/domain/corpus/read-model";
import { SEED_DETECTOR } from "../src/domain/models/builtins";
import { m } from "../src/paraglide/messages";
import {
  body,
  button,
  byRole,
  press,
  pressKey,
  render,
  unmount,
  waitFor,
} from "./dom";

const router = { invalidate: async () => {}, state: { isLoading: false } };
const routerModule = await import("@tanstack/react-router");
mock.module("@tanstack/react-router", () => ({
  ...routerModule,
  useRouter: () => router,
  Link: ({ children }: { children?: ReactNode }) => (
    <a href="/models">{children}</a>
  ),
}));
mock.module("../src/functions/photos", () => ({
  getInboxPhotos: async () => [],
}));
const calls: { kind: string; data: unknown }[] = [];
const remember =
  (kind: string) =>
  async ({ data }: { data: unknown }) => {
    calls.push({ kind, data });
    return { added: 1 };
  };
mock.module("../src/functions/corpus", () => ({
  addModelSamples: remember("add"),
  attachTag: remember("attach"),
  detachTag: remember("detach"),
  removeModelSamples: remember("remove"),
  setSampleSplit: remember("split"),
  setSamplesSplit: remember("splits"),
  importCorpusManifest: remember("archive"),
}));
const { AddSamplesDialog } =
  await import("../src/features/corpus/AddSamplesDialog");
const { CorpusTable } = await import("../src/features/corpus/CorpusTable");
const tags = [
  { id: crypto.randomUUID(), name: "Spring" },
  { id: crypto.randomUUID(), name: "Summer" },
];
const { ModalHost } = await import("../src/ui/kit/Modal");
const model = SEED_DETECTOR.id;
await render(
  <AddSamplesDialog
    model={model}
    name={SEED_DETECTOR.name}
    open
    tags={tags}
    experiments={[{ id: "spring", name: "Spring trial" }]}
    onClose={() => {}}
  />,
);
assert.ok(body.querySelector('input[type="file"]'));
await press(button(m.corpus_import_heading()));
assert.equal(
  body.querySelector('input[type="file"]')?.getAttribute("accept"),
  ".zip,application/zip",
);
await press(button(m.corpus_from_experiment()));
await press(button(m.add_action()));
assert.deepEqual(calls.pop(), {
  kind: "add",
  data: {
    model,
    images: { experiment: "spring" },
    tags: [],
    newTag: undefined,
  },
});

const images: SampleOverview[] = ["a", "b"].map((name) => ({
  digest: name.repeat(64),
  filename: `${name}.jpg`,
  split: "train",
  splitLocked: false,
  dishStatus: "absent",
  tags: [],
  state: "unread",
  detectionCount: null,
  pendingAiCount: 0,
  hasPendingScan: false,
  hasPendingAi: false,
  inferenceStatus: null,
  pendingAiInitial: false,
  reviewCount: null,
  draftCount: null,
  unclear: false,
}));
function Samples({ rows = images }: { rows?: SampleOverview[] }) {
  const [filters, setFilters] = useState<SampleFilters>({});
  return (
    <CorpusTable
      model={SEED_DETECTOR}
      tags={tags}
      filters={filters}
      setFilters={setFilters}
      images={rows}
      hasCurrentVersion={false}
      empty={null}
    />
  );
}
await render(
  <>
    <Samples />
    <ModalHost />
  </>,
);
for (const image of images)
  await press(
    body.querySelector(`[aria-label="${image.filename}"][role="checkbox"]`),
  );
const digests = images.map((row) => row.digest);
const menuTag = () =>
  byRole("menuitem").find((item) => item.textContent === tags[0]!.name);
for (const [label, kind] of [
  [m.corpus_attach_tag(), "attach"],
  [m.corpus_detach_tag(), "detach"],
]) {
  await press(button(label!));
  await press(await waitFor(menuTag, "tag choices appear"));
  assert.deepEqual(calls.pop(), {
    kind,
    data: { model, tag: tags[0]!.id, digests },
  });
}
await press(button(m.remove_action()));
await press(
  await waitFor(
    () =>
      byRole("alertdialog")[0]?.querySelector("button.ui-btn-danger") ??
      Array.from(
        byRole("dialog").at(-1)?.querySelectorAll("button") ?? [],
      ).find((b) => b.textContent === m.remove_action()),
    "remove confirmation appears",
  ),
);
assert.deepEqual(calls.pop(), { kind: "remove", data: { model, digests } });
await press(button(m.corpus_no_tag()));
await press(byRole("menuitemcheckbox")[0]);
await press(byRole("menuitemcheckbox")[1]);
assert.equal(byRole("menuitemcheckbox").length, 2);
assert.deepEqual(
  calls.splice(0),
  tags.map((tag) => ({
    kind: "attach",
    data: { model, tag: tag.id, digests: [digests[0]] },
  })),
);
await pressKey("Escape");
const pages = Array.from({ length: 21 }, (_, i) => ({
  ...images[0]!,
  digest: i.toString(16).padStart(64, "0"),
  filename: `sample-${i}.jpg`,
}));
await render(<Samples key="paged" rows={pages} />);
const labeled = (label: string) =>
  body.querySelector(`[aria-label="${label}"]`);
// The selection bar is one named toolbar; its text says how many are selected.
const selectionCount = () =>
  labeled(m.corpus_selection())?.querySelector(".tabular-nums")?.textContent ??
  null;
await press(labeled(m.ui_table_select_all()));
assert.ok(button(m.corpus_select_matching({ count: 21 })));
await press(labeled(m.ui_pagination_next()));
assert.equal(selectionCount(), null);
assert.equal(
  labeled(pages[20]!.filename)?.getAttribute("aria-checked"),
  "false",
);
await press(labeled(m.ui_pagination_previous()));
assert.equal(
  labeled(pages[0]!.filename)?.getAttribute("aria-checked"),
  "false",
);
await press(labeled(m.ui_table_select_all()));
await press(button(m.corpus_select_matching({ count: 21 })));
await press(labeled(m.ui_pagination_next()));
assert.equal(selectionCount(), m.corpus_selection_count({ count: 21 }));
assert.equal(
  labeled(pages[20]!.filename)?.getAttribute("aria-checked"),
  "true",
);
// Unchecking one row while acrossPages is active preserves the other 20 selected items.
await press(labeled(pages[20]!.filename));
assert.equal(selectionCount(), m.corpus_selection_count({ count: 20 }));
assert.equal(
  labeled(pages[20]!.filename)?.getAttribute("aria-checked"),
  "false",
);
await press(labeled(m.ui_pagination_previous()));
assert.equal(labeled(pages[0]!.filename)?.getAttribute("aria-checked"), "true");
await unmount();
console.log("Sample workflows passed");
