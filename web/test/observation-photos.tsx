import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act } from "react";

import { observation, records } from "../src/domain/experiments/testing";
import {
  body,
  browser,
  button,
  byRole,
  chooseFiles,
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
mock.module("../src/features/upload/client", () => ({
  storePhoto: async (file: File) => ({
    digest: Bun.hash(file.name).toString(16).padStart(64, "0"),
  }),
}));
const { AddPhotosDialog } =
  await import("../src/features/experiments/AddPhotosDialog");
const { RecordObservationDialog } =
  await import("../src/features/experiments/RecordObservationDialog");
const { m } = await import("../src/paraglide/messages");
const { formatList } = await import("../src/ui/lists");
const placing = {
  slots: [
    {
      id: "unit",
      code: "A1",
      treatment: "treatment",
      leftOn: null,
      photo: null,
      previous: null,
    },
  ],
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
} else if (process.argv[2] === "batch") {
  checking.resolve([]);
  const units = ["U1", "U2", "U3", "U4", "U5", "U6"].map((code, index) => ({
    id: code,
    code,
    treatment: "treatment",
    leftOn: null,
    photo: null,
    previous:
      index === 1
        ? { digest: "e".repeat(64), observedOn: "2026-08-02" }
        : index === 2
          ? { digest: "f".repeat(64), observedOn: "2026-09-30" }
          : null,
  }));
  await render(
    <AddPhotosDialog
      experiment="experiment"
      observation={{ ...observation(1), observedOn: "2026-09-08" }}
      placing={{ slots: units, inbox: [] }}
      open
      onClose={() => {}}
    />,
  );
  const drop = (...files: File[]) =>
    chooseFiles(body.querySelector('input[type="file"]'), files);
  const photo = (name: string) => new File(["photo"], name);
  const shot = (name: string, reason: string | null = null) => ({
    path: `/lab/${name}`,
    sharpness: null,
    suitable: reason === null,
    reason,
    alignment: [],
  });
  const record = (content: unknown) =>
    new File([JSON.stringify(content)], "plates.json");
  const rows = () =>
    byRole("combobox").map((box) => ({
      file: box.closest("li")!.querySelector("[title]")!.textContent,
      unit: box.textContent,
      row: box.closest("li")!,
    }));
  const pairs = () => rows().map(({ file, unit }) => `${file} ${unit}`);
  const row = (file: string) => rows().find((item) => item.file === file)!.row;
  const settle = (expected: string[], what: string) =>
    waitFor(() => Bun.deepEquals(pairs(), expected), what).catch((cause) => {
      console.error(pairs());
      throw cause;
    });

  // Without its record the batch would arrive with every repeat, so nothing is taken.
  await drop(photo("IMG_1.jpg"), record({ dishes: "none" }));
  await waitFor(
    () =>
      body.textContent.includes(
        m.photo_batch_unreadable({ file: "plates.json" }),
      ),
    "the record is refused",
  );
  assert.equal(rows().length, 0);

  const dishes = [
    [shot("IMG_5.jpg"), shot("IMG_4.jpg", "seeds are out of focus")],
    [shot("IMG_1.jpg", "seeds are out of focus")],
    [shot("IMG_2.jpg")],
    [shot("IMG_9.jpg")],
  ].map((shots) => ({ shots }));
  const none = m.observation_photos_unmatched();
  await drop(
    ...["IMG_1.jpg", "IMG_2.jpg", "IMG_4.jpg", "IMG_5.jpg", "loose.jpg"].map(
      photo,
    ),
    record({ dishes, skipped: [] }),
  );
  await settle(
    [
      `IMG_5.jpg ${none}`,
      `IMG_1.jpg ${none}`,
      `IMG_2.jpg ${none}`,
      `loose.jpg ${none}`,
    ],
    "the chosen shots arrive in the order of their dishes",
  );
  for (const notice of [
    m.photo_batch_used({ count: 3 }),
    m.photo_batch_missing({ count: 1 }),
    m.photo_batch_repeats({ count: 1 }),
  ])
    assert.ok(body.textContent.includes(notice), notice);
  assert.ok(
    row("IMG_1.jpg").textContent.includes(m.photo_batch_out_of_focus()),
  );

  await press(button(m.observation_photos_fill_in_order()));
  await settle(
    ["IMG_5.jpg U1", "IMG_1.jpg U2", "IMG_2.jpg U3", "loose.jpg U4"],
    "units follow the dishes",
  );
  // Only an earlier photo helps to recognize the dish.
  assert.ok(row("IMG_1.jpg").querySelector(`img[src*="${"e".repeat(64)}"]`));
  assert.equal(row("IMG_2.jpg").querySelector("img"), null);

  const leaveBlank = (file: string, unit: string) =>
    press(
      row(file).querySelector(
        `[aria-label="${m.observation_photos_leave_blank({ unit })}"]`,
      ),
    );
  await leaveBlank("IMG_1.jpg", "U2");
  await settle(
    ["IMG_5.jpg U1", "IMG_1.jpg U3", "IMG_2.jpg U4", "loose.jpg U5"],
    "the photos after a unit left blank move on",
  );
  // An earlier unit left blank later moves the others by one more.
  await leaveBlank("IMG_5.jpg", "U1");
  await settle(
    ["IMG_5.jpg U3", "IMG_1.jpg U4", "IMG_2.jpg U5", "loose.jpg U6"],
    "blank units add up",
  );
  assert.ok(
    body.textContent.includes(
      m.observation_photos_left_blank({ units: formatList(["U1", "U2"]) }),
    ),
  );
  await press(button(m.observation_photos_use_blank()));
  await settle(
    ["IMG_5.jpg U1", "IMG_1.jpg U2", "IMG_2.jpg U3", "loose.jpg U4"],
    "the units are filled again",
  );
  await leaveBlank("IMG_2.jpg", "U3");

  await act(async () => {
    body
      .querySelector("form")!
      .dispatchEvent(
        new browser.Event("submit", { bubbles: true, cancelable: true }),
      );
  });
  const [write] = writes as {
    data: { images: { unit: string; filename: string; unclear?: true }[] };
  }[];
  assert.deepEqual(
    write?.data.images.map(({ unit, filename, unclear }) => [
      unit,
      filename,
      unclear,
    ]),
    [
      ["U1", "IMG_5.jpg", undefined],
      ["U2", "IMG_1.jpg", true],
      ["U4", "IMG_2.jpg", undefined],
      ["U5", "loose.jpg", undefined],
    ],
  );
  console.log("a sorted batch pairs in the order of its dishes");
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
          experiment={{
            ...records().experiment,
            inoculatedOn: "2026-09-01",
          }}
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
