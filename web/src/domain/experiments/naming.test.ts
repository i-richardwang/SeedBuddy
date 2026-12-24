import { describe, expect, test } from "bun:test";

import {
  pairInOrder,
  replicateCodes,
  suggestUnit,
  unitPhotoFilename,
} from "./naming";

describe("unit naming", () => {
  test("codes a treatment's replicates in one series", () => {
    expect(replicateCodes("T1", 3, [])).toEqual(["T1-1", "T1-2", "T1-3"]);
  });

  test("continues the series past the codes already used", () => {
    expect(replicateCodes("T1", 2, ["T1-1", "t1-3"])).toEqual(["T1-2", "T1-4"]);
  });
});

describe("suggesting a unit from an image filename", () => {
  const codes = ["CK-1", "T1-1", "T1-2"];

  test("recognizes a code regardless of filename separator", () => {
    expect(suggestUnit("T1-2.jpg", codes)).toBe("T1-2");
    expect(suggestUnit(" t1_2.JPG ", codes)).toBe("T1-2");
    expect(suggestUnit("IMG_0413_T1-2.jpg", codes)).toBe("T1-2");
  });

  test("matches a unique prefix only at a separator", () => {
    for (const name of [
      "T1-1_D7.jpg",
      "T1-1_20260915.jpg",
      "T1-1 (1).jpg",
      "T1-1(1).jpg",
    ])
      expect(suggestUnit(name, codes)).toBe("T1-1");
    for (const name of ["T1-10_D7.jpg", "T1-1a.jpg"])
      expect(suggestUnit(name, codes)).toBeNull();
    expect(suggestUnit("T1-1_D7.jpg", ["T1", "T1-1"])).toBeNull();
    expect(suggestUnit("T1-1_CK-1.jpg", codes)).toBe("CK-1");
  });

  test("leaves an unmatched filename to the operator", () => {
    expect(suggestUnit("IMG_0413.jpg", codes)).toBeNull();
    expect(suggestUnit(".jpg", codes)).toBeNull();
    expect(suggestUnit("T1-9.jpg", codes)).toBeNull();
  });

  test("pairs photographs with open units in shooting order", () => {
    const pairs = pairInOrder(
      [
        { id: 1, filename: "IMG_0010.JPG" },
        { id: 2, filename: "IMG_0002.jpg" },
        { id: 3, filename: "IMG_0003.jpg" },
      ],
      ["ck-1", "ck-2"],
    );
    expect([...pairs]).toEqual([
      [2, "ck-1"],
      [3, "ck-2"],
    ]);
  });

  test("follows the dishes of a sorted batch before the filenames", () => {
    const pairs = pairInOrder(
      [
        { id: 1, filename: "IMG_0001.jpg" },
        { id: 2, filename: "IMG_0002.jpg", order: 1 },
        { id: 3, filename: "IMG_0003.jpg", order: 0 },
      ],
      ["ck-1", "ck-2", "ck-3"],
    );
    expect([...pairs]).toEqual([
      [3, "ck-1"],
      [2, "ck-2"],
      [1, "ck-3"],
    ]);
  });
});

describe("pairing the dishes of a sorted batch", () => {
  const dish = (order: number) => ({
    id: `dish ${order}`,
    filename: `IMG_${9 - order}.jpg`,
    order,
  });
  const loose = (id: string) => ({ id, filename: `${id}.jpg` });
  const units = ["U1", "U2", "U3", "U4", "U5"];

  test("leaves the unit of a dish without its photograph blank", () => {
    expect([...pairInOrder([dish(2), dish(0)], units)]).toEqual([
      ["dish 0", "U1"],
      ["dish 2", "U3"],
    ]);
  });

  test("puts the other photographs after the last dish, whether or not that one is here", () => {
    const images = [loose("b"), dish(0), loose("a"), dish(2)];
    expect(Object.fromEntries(pairInOrder(images, units))).toEqual({
      "dish 0": "U1",
      "dish 2": "U3",
      a: "U4",
      b: "U5",
    });
    expect(Object.fromEntries(pairInOrder(images, units, 4))).toEqual({
      "dish 0": "U1",
      "dish 2": "U3",
      a: "U5",
    });
  });

  test("gives no unit twice", () => {
    const twice = [dish(1), { ...dish(1), id: "same place" }];
    expect([...pairInOrder(twice, units).values()]).toEqual(["U2"]);
  });
});

describe("naming a photograph after its unit", () => {
  test("lets the photograph find the unit again", () => {
    const named = unitPhotoFilename("T1-01", "image.jpg");
    expect(named).toBe("T1-01 image.jpg");
    expect(suggestUnit(named, ["T1-01", "T1-10"])).toBe("T1-01");
    expect(unitPhotoFilename("T1-01", "t1_01.jpg")).toBe("t1_01.jpg");
  });

  test("keeps the filename where the code cannot be part of one", () => {
    expect(unitPhotoFilename("T1/01", "image.jpg")).toBe("image.jpg");
    const long = `${"a".repeat(250)}.jpg`;
    expect(unitPhotoFilename("T1-01", long)).toBe(long);
  });
});
