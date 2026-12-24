import { describe, expect, test } from "bun:test";

import { createPhotosOnHand } from "../upload/photos-on-hand";
import { createBatchIntake } from "./batch-intake";

const photo = (name: string) => new File([name], name);

/** A record whose content arrives when told to. */
function record(dishes: string[][], name = "plates.json") {
  const read = Promise.withResolvers<string>();
  const file = new File([], name);
  file.text = () => read.promise;
  const content = JSON.stringify({
    dishes: dishes.map((paths) => ({
      shots: paths.map((path) => ({ path, suitable: true, reason: null })),
    })),
    skipped: [],
  });
  return { file, arrive: () => read.resolve(content), fail: read.reject };
}

function intake() {
  const onHand = createPhotosOnHand({ store: () => new Promise(() => {}) });
  const batch = createBatchIntake(onHand);
  return {
    batch,
    onHand,
    names: () => onHand.photos().map(({ filename }) => filename),
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("taking in a sorted batch", () => {
  test("drops are settled in the order they were made, however long their records take", async () => {
    const { batch, names } = intake();
    const slow = record([["/lab/A.jpg", "/lab/B.jpg"]]);
    // The same folder reviewed again: the other shot is the better one.
    const fast = record([["/lab/B.jpg", "/lab/A.jpg"]]);
    batch.receive([slow.file, photo("A.jpg"), photo("B.jpg")]);
    batch.receive([fast.file]);
    batch.receive([photo("loose.jpg")]);
    fast.arrive();
    await settled();
    expect(batch.state()).toMatchObject({ batch: null, reading: true });
    expect(names()).toEqual([]);

    slow.arrive();
    await settled();
    expect(batch.state().reading).toBeFalse();
    expect(batch.state().batch!.dishes.map(({ path }) => path)).toEqual([
      "/lab/B.jpg",
    ]);
    // A.jpg was taken by the first record and passed over by the later one.
    expect(names()).toEqual(["loose.jpg"]);
    expect(batch.state().passedOver).toEqual(["A.jpg"]);
  });

  test("a batch and its photos appear together", async () => {
    const { batch, onHand, names } = intake();
    const plates = record([["/lab/B.jpg"], ["/lab/A.jpg"]]);
    const seen: { reading: boolean; photos: number }[] = [];
    batch.subscribe(() =>
      queueMicrotask(() =>
        seen.push({
          reading: batch.state().reading,
          photos: onHand.photos().length,
        }),
      ),
    );
    batch.receive([photo("A.jpg"), photo("B.jpg"), plates.file]);
    await settled();
    plates.arrive();
    await settled();
    expect(names()).toEqual(["B.jpg", "A.jpg"]);
    expect(seen).toEqual([
      { reading: true, photos: 0 },
      { reading: false, photos: 2 },
    ]);
  });

  test("a record still being read when the dialog closes changes nothing", async () => {
    const { batch, names } = intake();
    const before = record([["/lab/A.jpg"]]);
    batch.receive([before.file, photo("A.jpg")]);
    batch.stop();
    expect(batch.state().reading).toBeFalse();
    const after = record([["/lab/B.jpg"]]);
    batch.receive([after.file, photo("B.jpg")]);
    after.arrive();
    before.arrive();
    await settled();
    expect(names()).toEqual(["B.jpg"]);
    expect(batch.state().batch!.dishes).toHaveLength(1);
  });

  test("photos of one name in different folders refuse the record, and no file is taken", async () => {
    const { batch, names } = intake();
    const plates = record([["/lab/left/A.jpg"], ["/lab/right/a.jpg"]]);
    plates.arrive();
    batch.receive([plates.file, photo("A.jpg"), photo("a.jpg")]);
    await settled();
    expect(batch.state()).toMatchObject({
      batch: null,
      refusal: {
        kind: "clash",
        record: "plates.json",
        paths: ["left/A.jpg", "right/a.jpg"],
      },
      reading: false,
    });
    expect(names()).toEqual([]);
  });

  test("a later record that clashes leaves the earlier one in force", async () => {
    const { batch, names } = intake();
    const [left, right] = [
      record([["/lab/left/A.jpg"]]),
      record([["/lab/right/A.jpg"]], "right.json"),
    ];
    left.arrive();
    right.arrive();
    batch.receive([left.file, photo("A.jpg")]);
    batch.receive([right.file]);
    await settled();
    expect(batch.state().refusal).toMatchObject({
      kind: "clash",
      record: "right.json",
    });
    expect(batch.state().batch!.dishes.map(({ path }) => path)).toEqual([
      "/lab/left/A.jpg",
    ]);
    expect(names()).toEqual(["A.jpg"]);
  });

  test("two files that could be the same photo of the record are refused rather than one passed over", async () => {
    const { batch, names } = intake();
    batch.receive([photo("A.jpg")]);
    expect(names()).toEqual(["A.jpg"]);
    const plates = record([["/lab/A.jpg"], ["/lab/B.jpg"]]);
    plates.arrive();
    batch.receive([plates.file, photo("a.JPG"), photo("B.jpg")]);
    await settled();
    expect(batch.state()).toMatchObject({
      batch: null,
      refusal: { kind: "same_name", files: ["A.jpg", "a.JPG"] },
    });
    expect(names()).toEqual(["A.jpg"]);
  });

  test("a record that cannot be read adds nothing and holds up no later drop", async () => {
    const { batch, names } = intake();
    const broken = record([]);
    broken.fail(new Error("The file is gone"));
    batch.receive([broken.file, photo("A.jpg")]);
    batch.receive([photo("B.jpg")]);
    await settled();
    expect(names()).toEqual(["B.jpg"]);
    expect(batch.state().refusal).toBeNull();
  });
});
