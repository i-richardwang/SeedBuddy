import assert from "node:assert/strict";

import { mock } from "bun:test";
import { useState } from "react";

import type { CultureEventType } from "../src/domain/experiments/culture-events";
import type {
  ObservationFrame,
  PhotoSlot,
} from "../src/domain/experiments/read-model";
import { today } from "../src/domain/experiments/schema";
import { observation, records } from "../src/domain/experiments/testing";
import {
  body,
  button,
  byRole,
  chooseFiles,
  press,
  render,
  unmount,
  waitFor,
} from "./dom";

const DAY = "33333333-3333-4333-8333-333333333333";
const EARLIER = "2026-08-01";
const day = { ...observation(2), id: DAY, observedOn: "2026-08-08" };
const treatments = ["Control", "High salt"].map((name, index) => ({
  id: `t-${index + 1}`,
  name,
  note: "",
  factor: null,
  position: index + 1,
}));
let slots: PhotoSlot[] = ["T1-01", "T1-02", "T2-01", "T2-02"].map(
  (code, index) => ({
    id: code,
    code,
    treatment: treatments[index < 2 ? 0 : 1]!.id,
    leftOn: null,
    photo: null,
    previous:
      index === 0 ? { digest: "e".repeat(64), observedOn: EARLIER } : null,
  }),
);
const change = (unit: string, value: Partial<PhotoSlot>) => {
  slots = slots.map((slot) =>
    slot.id === unit ? { ...slot, ...value } : slot,
  );
};

let reload = () => {};
const visits: unknown[] = [];
mock.module("@tanstack/react-router", () => ({
  useRouter: () => ({
    invalidate: async () => reload(),
    navigate: async (target: unknown) => {
      visits.push(target);
    },
  }),
}));
type Placing = {
  images: {
    unit: string;
    digest: string;
    filename: string;
    replaces: string | null;
  }[];
};
const placed: Placing["images"] = [];
/** What someone else does while a photo is on its way. */
let meanwhile = () => {};
const recorded: unknown[] = [];
mock.module("../src/functions/experiments", () => ({
  updateObservationImages: async ({ data }: { data: Placing }) => {
    const [image] = data.images;
    assert.ok(image);
    meanwhile();
    meanwhile = () => {};
    const held = slots.find(({ id }) => id === image.unit)!;
    if (held.photo !== image.replaces)
      throw {
        kind: "business_failure",
        code: "observation_image_conflict",
        category: "conflict",
        details: { overtaken: [{ id: DAY, code: held.code }] },
      };
    placed.push(image);
    change(image.unit, { photo: image.digest });
  },
  createCultureEvents: async ({
    data: { units },
  }: {
    data: { units: string[]; type: CultureEventType };
  }) => {
    change(units[0]!, { leftOn: day.observedOn });
    return { recorded: [], passedOver: [] };
  },
  createObservation: async ({ data }: { data: unknown }) => {
    recorded.push(data);
    return { ...day, id: "new-day" };
  },
}));
let offline = false;
let arrival = Promise.resolve();
let uploads = 0;
mock.module("../src/features/upload/client", () => ({
  storePhoto: async (file: File) => {
    uploads += 1;
    await arrival;
    if (offline) throw new Error("The network is unreachable");
    return { digest: (await file.text()).repeat(64) };
  },
}));

const { UnitCapture } = await import("../src/features/experiments/UnitCapture");
const { CaptureDayDialog } =
  await import("../src/features/experiments/CaptureDayDialog");
const { formatDay } = await import("../src/ui/Day");
const { m } = await import("../src/paraglide/messages");

function Capture() {
  const [, setRead] = useState(0);
  const [unit, setUnit] = useState<string>();
  const [treatment, setTreatment] = useState<string>();
  reload = () => setRead((count) => count + 1);
  return (
    <UnitCapture
      experiment="experiment"
      observation={day}
      observations={[day]}
      treatments={treatments}
      slots={slots}
      treatment={treatment}
      unit={unit}
      finish="finish"
      onTreatment={setTreatment}
      onUnit={setUnit}
    />
  );
}

const shown = () => body.querySelector("h2")?.textContent;
const count = (completed: number, total: number) =>
  body.textContent.includes(m.progress_count({ completed, total }));
const camera = () => body.querySelector('input[type="file"]');
const shoot = (content: string, name = "image.jpg") =>
  chooseFiles(camera(), [new File([content], name, { type: "image/jpeg" })]);
const reach = (code: string) =>
  waitFor(() => shown() === code, `${code} is up next`);

await render(<Capture />);
assert.equal(shown(), "T1-01");
assert.ok(count(0, 4));
assert.equal(camera()?.getAttribute("capture"), "environment");
// The dish as it was, to recognize it by.
assert.ok(
  body.textContent.includes(m.capture_previous({ day: formatDay(EARLIER) })),
);

const arriving = Promise.withResolvers<void>();
arrival = arriving.promise;
await shoot("a");
assert.ok(
  byRole("combobox").every((box) => box.hasAttribute("data-disabled")),
  "nobody leaves a unit whose photo is on its way",
);
arriving.resolve();
await reach("T1-02");
assert.ok(
  byRole("combobox").every((box) => !box.hasAttribute("data-disabled")),
);
assert.deepEqual(placed, [
  {
    unit: "T1-01",
    digest: "a".repeat(64),
    filename: "T1-01 image.jpg",
    replaces: null,
  },
]);
assert.ok(count(1, 4));

// A failed upload keeps the photo for its unit.
offline = true;
await shoot("b");
const retry = await waitFor(
  () => button(m.retry_action()),
  "the failure offers another try",
);
assert.equal(shown(), "T1-02");
assert.ok(body.textContent.includes("The network is unreachable"));
offline = false;
await press(retry);
await reach("T2-01");
assert.equal(placed.at(-1)?.unit, "T1-02");

await chooseFiles(camera(), [new File(["x"], "notes.txt")]);
await waitFor(
  () => body.textContent.includes(m.image_file_unsupported()),
  "a file that is no photo is refused",
);
assert.equal(placed.length, 2);

await press(button(m.capture_skip()));
await reach("T2-02");

// A dish recorded missing is no longer waited for, and the round goes on.
await press(button(m.culture_event_menu_record()));
const status = await waitFor(
  () => byRole("dialog")[0]?.querySelector('[role="combobox"]'),
  "the status can be chosen",
);
await press(status);
await press(
  await waitFor(
    () =>
      byRole("option").find(
        (option) => option.textContent === m.culture_event_missing(),
      ),
    "the statuses open",
  ),
);
await press(button(m.culture_event_record_action()));
await reach("T2-01");
await waitFor(() => count(2, 3), "the missing dish leaves the count");
assert.ok(button(m.capture_skip())?.hasAttribute("disabled"));

await shoot("c");
await waitFor(
  () => body.textContent.includes(m.capture_done()),
  "the round ends",
);
assert.ok(body.textContent.includes("finish"));
assert.ok(count(3, 3));
assert.ok(
  byRole("combobox").some(
    (box) => box.textContent === m.experiment_column_unit(),
  ),
  "no unit is chosen, and the box says what it is for",
);

// A unit already photographed can be taken again.
const choice = byRole("combobox").find(
  (box) => box.getAttribute("aria-label") === m.experiment_column_unit(),
);
await press(choice);
await press(
  await waitFor(
    () =>
      byRole("option").find(
        (option) =>
          option.textContent === m.capture_unit_taken({ unit: "T1-01" }),
      ),
    "the units open",
  ),
);
await reach("T1-01");
assert.ok(button(m.capture_retake()));
await shoot("d");
await waitFor(
  () => body.textContent.includes(m.capture_done()),
  "the round is complete again",
);
assert.equal(placed.at(-1)?.unit, "T1-01");
assert.equal(placed.at(-1)?.replaces, "a".repeat(64));

// Someone else photographs the unit first: theirs is shown before this one can take its place.
change("T2-01", { photo: null });
await render(<Capture />);
await reach("T2-01");
const theirs = "f".repeat(64);
meanwhile = () => change("T2-01", { photo: theirs });
const [sent, before] = [uploads, placed.length];
await shoot("9");
const latest = await waitFor(
  () => button(m.unit_photo_load_latest()),
  "the conflict offers the latest photo",
);
assert.ok(
  body.textContent.includes(m.error_unit_photo_overtaken({ units: "T2-01" })),
);
assert.equal(button(m.retry_action()), undefined);
await press(latest);
await waitFor(
  () => body.querySelector(`img[src*="${theirs}"]`),
  "their photo is shown",
);
assert.equal(shown(), "T2-01", "the unit stays though it is photographed");
assert.equal(placed.length, before);
await press(button(m.capture_use_mine()));
await waitFor(() => placed.length > before, "the photo takes its place");
assert.deepEqual(placed.at(-1), {
  unit: "T2-01",
  digest: "9".repeat(64),
  filename: "T2-01 image.jpg",
  replaces: theirs,
});
assert.equal(uploads, sent + 1, "the photo is uploaded once");
await render(null);

const frame = (over: Partial<ObservationFrame>): ObservationFrame => ({
  ...day,
  manualCoverage: null,
  photographed: 0,
  available: 4,
  vacant: 4,
  ...over,
});
const chooseDay = async (observations: ObservationFrame[]) => {
  await render(
    <CaptureDayDialog
      experiment={{ ...records().experiment, inoculatedOn: "2026-07-01" }}
      observations={observations}
      open
      onClose={() => {}}
    />,
  );
  await press(
    await waitFor(() => button(m.capture_start()), "the dialog opens"),
  );
  await waitFor(() => visits.length > 0, "the photos start");
  const [target] = visits.splice(0) as { search: unknown }[];
  await render(null);
  return target?.search;
};
assert.deepEqual(await chooseDay([frame({ observedOn: today() })]), {
  observation: DAY,
});
assert.deepEqual(recorded, []);
assert.deepEqual(await chooseDay([frame({})]), { observation: "new-day" });
assert.deepEqual(recorded, [
  {
    experiment: records().experiment.id,
    observedOn: today(),
    note: "",
    images: [],
  },
]);

console.log("photos follow their units");
await unmount();
