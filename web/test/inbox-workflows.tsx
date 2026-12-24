import assert from "node:assert/strict";

import { mock } from "bun:test";
import { useState } from "react";

import type { ExperimentFrame } from "../src/domain/experiments/read-model";
import { observation, records } from "../src/domain/experiments/testing";
import type { InboxPhoto } from "../src/domain/photos/read-model";
import { m } from "../src/paraglide/messages";
import { body, button, byRole, press, render, unmount, waitFor } from "./dom";

const routerModule = await import("@tanstack/react-router");
const router = { invalidate: async () => {}, state: { isLoading: false } };
mock.module("@tanstack/react-router", () => ({
  ...routerModule,
  useRouter: () => router,
}));

const inbox: InboxPhoto[] = ["A1", "A2", "loose"].map((name, index) => ({
  digest: String(index).repeat(64),
  filename: `${name}.jpg`,
  width: 100,
  height: 80,
  bytes: 100,
  dishStatus: "absent",
  addedAt: "2026-09-01T00:00:00Z",
}));
const [first, second] = inbox as [InboxPhoto, InboxPhoto, InboxPhoto];
const calls: { kind: string; data: unknown }[] = [];
const remember =
  <Result,>(kind: string, result: Result) =>
  async ({ data }: { data: unknown }) => {
    calls.push({ kind, data });
    return result;
  };
const source = records();
const day = { ...observation(1), available: 2, photographed: 0 };
const frame = {
  experiment: source.experiment,
  model: source.model,
  observations: [day],
} as unknown as ExperimentFrame;
const tag = { id: crypto.randomUUID(), name: "Spring" };

const photos = await import("../src/functions/photos");
mock.module("../src/functions/photos", () => ({
  ...photos,
  getInboxPhotos: async () => inbox,
  removePhotos: remember("remove", undefined),
}));
const corpus = await import("../src/functions/corpus");
mock.module("../src/functions/corpus", () => ({
  ...corpus,
  getModelTags: async () => [tag],
  addModelSamples: remember("samples", { added: 2 }),
}));
const experiments = await import("../src/functions/experiments");
mock.module("../src/functions/experiments", () => ({
  ...experiments,
  getExperimentPage: async () => ({ frame }),
  getPhotoSlots: async ({ data }: { data: { observation?: string } }) => {
    calls.push({ kind: "slots", data });
    return ["A1", "A2"].map((code) => ({
      id: code,
      code,
      treatment: "treatment",
      leftOn: null,
      photo: null,
      previous: null,
    }));
  },
  getPlacedPhotos: async () => [],
  createObservation: remember("record", undefined),
  updateObservationImages: remember("add", undefined),
}));

const { InboxPhotosTable } =
  await import("../src/features/photos/InboxPhotosTable");
const { InboxSelectionBar } =
  await import("../src/features/photos/InboxSelectionBar");
const { ModalHost } = await import("../src/ui/kit/Modal");

function Inbox({
  experiments = [{ id: source.experiment.id, name: "Spring trial" }],
}: {
  experiments?: { id: string; name: string }[];
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  return (
    <>
      <InboxPhotosTable
        photos={inbox}
        selected={selected}
        setSelected={setSelected}
      />
      <InboxSelectionBar
        photos={inbox.filter((photo) => selected.has(photo.digest))}
        experiments={experiments}
        models={[source.model]}
        onClear={() => setSelected(new Set())}
      />
      <ModalHost />
    </>
  );
}
const select = (photo: InboxPhoto) =>
  press(
    body.querySelector(
      `[aria-label="${m.inbox_select_photo({ name: photo.filename })}"]`,
    ),
  );
const dialog = (title: string) =>
  waitFor(
    () => byRole("dialog").find((item) => item.textContent.includes(title)),
    `the “${title}” dialog opens`,
  );
const closed = () =>
  waitFor(() => !byRole("dialog").length, "the dialog closes");
const enabled = (text: string) =>
  waitFor(() => {
    const found = button(text);
    return found && !found.hasAttribute("disabled") && found;
  }, `“${text}” is ready`);
const images = [first, second].map(({ digest, filename }) => ({
  unit: filename.replace(".jpg", ""),
  digest,
  filename,
  replaces: null,
}));

await render(<Inbox />);
assert.equal(button(m.inbox_place()), undefined);
// Later picks still arrive in the inbox's order, so filling units in order follows it.
await select(second);
await select(first);
assert.ok(body.textContent.includes(m.inbox_selection_count({ count: 2 })));

await press(button(m.inbox_place()));
await dialog(m.place_photos_heading({ count: 2 }));
await press(await enabled(m.place_photos_choose_units()));
await dialog(m.observation_record());
assert.deepEqual(calls.pop(), {
  kind: "slots",
  data: { experiment: source.experiment.id, observation: undefined },
});
await press(await enabled(m.observation_record_count({ count: 2 })));
const recorded = calls.pop();
assert.equal(recorded?.kind, "record");
assert.partialDeepStrictEqual(recorded?.data, { images });
await closed();

// An observation that already exists takes the photos through its own dialog.
await press(button(m.inbox_place()));
await dialog(m.place_photos_heading({ count: 2 }));
await enabled(m.place_photos_choose_units());
await press(byRole("combobox").at(-1));
await press(
  await waitFor(
    () =>
      byRole("option").find((item) => item.textContent.includes("Sep 1, 2026")),
    "the observation days are offered",
  ),
);
await press(await enabled(m.place_photos_choose_units()));
await dialog(m.observation_photos_heading({ observation: "Sep 1, 2026" }));
assert.deepEqual(calls.pop(), {
  kind: "slots",
  data: { experiment: source.experiment.id, observation: day.id },
});
await press(await enabled(m.observation_photos_match_count({ count: 2 })));
assert.deepEqual(calls.pop(), {
  kind: "add",
  data: { experiment: source.experiment.id, observation: day.id, images },
});
await closed();

await press(button(m.corpus_add_menu()));
await press(
  await waitFor(() => byRole("menuitem")[0], "the models are offered"),
);
await dialog(m.corpus_add_menu());
await press(await enabled(m.add_action()));
assert.deepEqual(calls.pop(), {
  kind: "samples",
  data: {
    model: source.model.id,
    images: images.map(({ digest, filename }) => ({ digest, filename })),
    tagIds: [],
    tagName: undefined,
  },
});
await closed();

await press(button(m.remove_action()));
const confirm = await waitFor(
  () => byRole("alertdialog")[0] ?? byRole("dialog")[0],
  "removal asks first",
);
assert.ok(
  confirm.textContent.includes(m.inbox_remove_selected_confirm({ count: 2 })),
);
await press(
  [...confirm.querySelectorAll("button")].find(
    (item) => item.textContent === m.remove_action(),
  ),
);
assert.deepEqual(calls.pop(), {
  kind: "remove",
  data: { digests: images.map(({ digest }) => digest) },
});
await waitFor(
  () => button(m.inbox_place()) === undefined,
  "removing clears the selection",
);

await render(<Inbox key="no-experiments" experiments={[]} />);
await select(first);
assert.equal(button(m.inbox_place())?.getAttribute("aria-disabled"), "true");

await unmount();
console.log("Inbox workflows passed");
