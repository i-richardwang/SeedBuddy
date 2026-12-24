import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act } from "react";

import type { PhotoSlot } from "../src/domain/experiments/read-model";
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
let refusal: unknown;
let latestSlots: PhotoSlot[] | null = null;
/** Someone else has given the unit another photo since the dialog read it. */
const overtaken = (code: string) => ({
  kind: "business_failure",
  code: "observation_image_conflict",
  category: "conflict",
  details: {
    overtaken: [{ id: "11111111-1111-4111-8111-111111111111", code }],
  },
});
const uploaded: string[] = [];
mock.module("../src/functions/photos", () => ({
  getInboxPhotos: async () => singlePhotos,
}));
mock.module("../src/functions/experiments", () => ({
  getPlacedPhotos: () => checking.promise,
  getPhotoSlots: async () => latestSlots,
  updateObservationImages: async (request: unknown) => {
    writes.push(request);
    const refused = refusal;
    refusal = undefined;
    if (refused) throw refused;
  },
  createObservation: async (request: unknown) => {
    writes.push(request);
  },
}));
mock.module("../src/features/upload/client", () => ({
  storePhoto: async (file: File) => {
    uploaded.push(file.name);
    return { digest: digestOf(file.name) };
  },
}));
const digestOf = (name: string) =>
  Bun.hash(name).toString(16).padStart(64, "0");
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
const slot = (code: string, previous: PhotoSlot["previous"] = null) => ({
  id: code,
  code,
  treatment: "treatment",
  leftOn: null,
  photo: null,
  previous,
});
const drop = (...files: File[]) =>
  chooseFiles(body.querySelector('input[type="file"]'), files);
const photo = (name: string) => new File(["photo"], name);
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
const none = m.observation_photos_unmatched();
const submitButton = () => body.querySelector("button[form]");
const submitForm = () =>
  act(async () => {
    body
      .querySelector("form")!
      .dispatchEvent(
        new browser.Event("submit", { bubbles: true, cancelable: true }),
      );
  });
const lastImages = () =>
  (writes.at(-1) as { data: { images: unknown[] } }).data.images;

if (process.argv[2] === "single") {
  const { UnitPhotoDialog } =
    await import("../src/features/experiments/UnitPhotoDialog");
  await render(
    <UnitPhotoDialog
      experiment="experiment"
      observation="day"
      unit="unit"
      photo={null}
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
  refusal = overtaken("A1");
  await press(submitButton());
  const mine = { unit: "unit", digest: "b".repeat(64), filename: "B1.jpg" };
  assert.deepEqual(writes, [
    {
      data: {
        experiment: "experiment",
        observation: "day",
        images: [{ ...mine, replaces: null }],
      },
    },
  ]);
  // Their photo is shown before it can be replaced, and the choice made stays.
  assert.ok(
    body.textContent.includes(m.error_unit_photo_overtaken({ units: "A1" })),
  );
  const theirs = "c".repeat(64);
  latestSlots = [{ ...slot("A1"), id: "unit", photo: theirs }];
  await press(button(m.unit_photo_load_latest()));
  await waitFor(
    () => body.querySelector(`img[src*="${theirs}"]`),
    "their photo is shown",
  );
  assert.ok(body.textContent.includes(m.unit_photo_now()));
  assert.equal(submitButton()?.textContent, m.unit_replace());
  await press(submitButton());
  assert.deepEqual(lastImages(), [{ ...mine, replaces: theirs }]);
  console.log("single photo assignment uses the selected radio");
} else if (process.argv[2] === "batch") {
  checking.resolve([]);
  const units = ["U1", "U2", "U3", "U4", "U5", "U6", "U7"].map((code, index) =>
    slot(
      code,
      index === 1
        ? { digest: "e".repeat(64), observedOn: "2026-08-02" }
        : index === 2
          ? { digest: "f".repeat(64), observedOn: "2026-09-30" }
          : null,
    ),
  );
  await render(
    <AddPhotosDialog
      experiment="experiment"
      observation={{ ...observation(1), observedOn: "2026-09-08" }}
      placing={{ slots: units, inbox: [] }}
      open
      onClose={() => {}}
    />,
  );
  const shot = (name: string, reason: string | null = null) => ({
    path: `/lab/${name}`,
    sharpness: null,
    suitable: reason === null,
    reason,
    alignment: [],
  });
  const record = (content: unknown) =>
    new File([JSON.stringify(content)], "plates.json");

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

  // Nor when two of its photos would arrive under one name, and it says which.
  await drop(
    photo("IMG_1.jpg"),
    photo("IMG_2.jpg"),
    record({
      dishes: [
        { shots: [shot("left/IMG_1.jpg")] },
        { shots: [shot("right/img_1.JPG")] },
        { shots: [shot("IMG_2.jpg")] },
      ],
      skipped: [],
    }),
  );
  await waitFor(
    () =>
      body.textContent.includes(m.photo_batch_clash({ file: "plates.json" })),
    "the clash is reported",
  );
  assert.ok(body.textContent.includes("left/IMG_1.jpg"));
  assert.ok(body.textContent.includes("right/img_1.JPG"));
  assert.equal(rows().length, 0);

  const dishes = [
    [shot("IMG_5.jpg"), shot("IMG_4.jpg", "seeds are out of focus")],
    [shot("IMG_1.jpg", "seeds are out of focus")],
    [shot("IMG_2.jpg")],
    [shot("IMG_9.jpg")],
  ].map((shots) => ({ shots }));
  const plates = record({ dishes, skipped: [] });
  const reading = Promise.withResolvers<void>();
  const content = await plates.text();
  plates.text = async () => {
    await reading.promise;
    return content;
  };
  await drop(
    ...["IMG_1.jpg", "IMG_2.jpg", "IMG_4.jpg", "IMG_5.jpg", "loose.jpg"].map(
      photo,
    ),
    plates,
  );
  // Until the record is read nobody knows which photos to use.
  assert.equal(submitButton()?.textContent, m.observation_photos_uploading());
  assert.ok(submitButton()?.hasAttribute("disabled"));
  assert.equal(rows().length, 0);
  reading.resolve();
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

  const leftBlank = (...codes: string[]) =>
    body.textContent.includes(
      m.observation_photos_left_blank({ units: formatList(codes) }),
    );
  await press(button(m.observation_photos_fill_in_order()));
  await settle(
    ["IMG_5.jpg U1", "IMG_1.jpg U2", "IMG_2.jpg U3", "loose.jpg U5"],
    "units follow the dishes, and the one without its photo keeps its unit",
  );
  assert.ok(leftBlank("U4"));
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
    ["IMG_5.jpg U1", "IMG_1.jpg U3", "IMG_2.jpg U4", "loose.jpg U6"],
    "the photos after a unit left blank move on",
  );
  // An earlier unit left blank later moves the others by one more.
  await leaveBlank("IMG_5.jpg", "U1");
  await settle(
    ["IMG_5.jpg U3", "IMG_1.jpg U4", "IMG_2.jpg U5", "loose.jpg U7"],
    "blank units add up",
  );
  assert.ok(leftBlank("U1", "U2", "U6"));
  await press(button(m.observation_photos_use_blank()));
  await settle(
    ["IMG_5.jpg U1", "IMG_1.jpg U2", "IMG_2.jpg U3", "loose.jpg U4"],
    "the units are filled again",
  );
  // A photo taken off the list leaves its unit blank, and finds it again.
  await press(
    row("IMG_1.jpg").querySelector(
      `[aria-label="${m.ui_drop_zone_remove({ file: "IMG_1.jpg" })}"]`,
    ),
  );
  await settle(
    ["IMG_5.jpg U1", "IMG_2.jpg U3", "loose.jpg U4"],
    "nothing moves up into the gap",
  );
  assert.ok(leftBlank("U2"));
  await drop(photo("IMG_9.jpg"), photo("IMG_1.jpg"));
  await settle(
    [
      "IMG_5.jpg U1",
      "IMG_2.jpg U3",
      "loose.jpg U5",
      "IMG_1.jpg U2",
      "IMG_9.jpg U4",
    ],
    "photos that come later take the place of their dish",
  );
  await leaveBlank("IMG_2.jpg", "U3");

  await submitForm();
  const place = (unit: string, filename: string, unclear?: true) => ({
    unit,
    digest: digestOf(filename),
    filename,
    replaces: null,
    ...(unclear ? { unclear } : {}),
  });
  assert.deepEqual(lastImages(), [
    place("U1", "IMG_5.jpg"),
    place("U4", "IMG_2.jpg"),
    place("U6", "loose.jpg"),
    place("U2", "IMG_1.jpg", true),
    place("U5", "IMG_9.jpg"),
  ]);
  console.log("a sorted batch pairs in the order of its dishes");
} else if (process.argv[2] === "overtaken") {
  checking.resolve([]);
  const slots = ["A1", "A2", "A3"].map((code) => slot(code));
  await render(
    <AddPhotosDialog
      experiment="experiment"
      observation={{ ...observation(1), observedOn: "2026-09-08" }}
      placing={{ slots, inbox: [] }}
      open
      onClose={() => {}}
    />,
  );
  await drop(photo("A1.jpg"), photo("IMG_2.jpg"));
  await settle(["A1.jpg A1", `IMG_2.jpg ${none}`], "the photos are uploaded");
  await press(button(m.observation_photos_fill_in_order()));
  await settle(["A1.jpg A1", "IMG_2.jpg A2"], "both photos have a unit");

  refusal = overtaken("A1");
  await submitForm();
  const place = (
    unit: string,
    filename: string,
    replaces: string | null = null,
  ) => ({ unit, digest: digestOf(filename), filename, replaces });
  assert.deepEqual(lastImages(), [
    place("A1", "A1.jpg"),
    place("A2", "IMG_2.jpg"),
  ]);
  assert.ok(
    body.textContent.includes(m.error_unit_photo_overtaken({ units: "A1" })),
  );
  const theirs = "c".repeat(64);
  latestSlots = [{ ...slots[0]!, photo: theirs }, slots[1]!, slots[2]!];
  await press(button(m.unit_photo_load_latest()));
  await settle(
    [`A1.jpg ${none}`, "IMG_2.jpg A2"],
    "only the photo whose unit has moved on needs its unit chosen again",
  );
  assert.equal(button(m.unit_photo_load_latest()), undefined);

  await press(row("A1.jpg").querySelector('[role="combobox"]'));
  await press(
    await waitFor(
      () =>
        byRole("option").find(
          (option) =>
            option.textContent === m.observation_replace_unit({ code: "A1" }),
        ),
      "the unit says that it has a photo now",
    ),
  );
  await submitForm();
  assert.deepEqual(lastImages(), [
    place("A1", "A1.jpg", theirs),
    place("A2", "IMG_2.jpg"),
  ]);
  assert.deepEqual(uploaded, ["A1.jpg", "IMG_2.jpg"], "nothing is sent twice");
  console.log("photos wait for a new decision when their unit has moved on");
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
      [
        {
          unit: "unit",
          digest: "a".repeat(64),
          filename: "A1.jpg",
          replaces: null,
        },
      ],
    );
    await render(null);
  }
  console.log("inbox submission is gated");
}
await unmount();
