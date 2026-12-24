import { describe, expect, test } from "bun:test";

import {
  clashingFiles,
  clashingPaths,
  dishPhotoNamed,
  joinBatches,
  type PhotoBatch,
  readPhotoBatch,
  sortByBatch,
} from "./batch";

const FOCUS = "seeds are out of focus";

function shot(name: string, reason: string | null = null) {
  return {
    path: `/home/lab/plates/${name}`,
    sharpness: null,
    suitable: reason === null,
    reason,
    alignment: [
      [1, 0, 0],
      [0, 1, 0],
    ],
  };
}

function decision(name: string, suitable: boolean | null, note = "") {
  return { chosen: `/home/lab/plates/${name}`, suitable, note };
}

function read(dishes: unknown[], skipped: unknown[] = []): PhotoBatch {
  const batch = readPhotoBatch(JSON.stringify({ dishes, skipped }));
  if (!batch) throw new Error("The record was refused");
  return batch;
}

const files = (...names: string[]) => names.map((name) => ({ name }));

describe("reading a record of sorted photographs", () => {
  test("takes the recommended shot of each dish until one is confirmed", () => {
    const batch = read(
      [
        { shots: [shot("b.jpg"), shot("a.jpg", FOCUS)] },
        {
          shots: [shot("c.jpg"), shot("d.jpg")],
          decision: decision("d.jpg", true),
        },
      ],
      [{ path: "/home/lab/plates/notes.png", reason: "no dish found" }],
    );
    expect(batch.dishes.map(({ filename }) => filename)).toEqual([
      "b.jpg",
      "d.jpg",
    ]);
    expect(batch.repeats).toEqual([
      "/home/lab/plates/a.jpg",
      "/home/lab/plates/c.jpg",
    ]);
    expect(batch.skipped).toEqual(["/home/lab/plates/notes.png"]);
  });

  test("marks a photograph unclear by the reviewer's word, or else the sorting's", () => {
    const verdict = (dish: unknown) => {
      const { unclear, reason } = read([dish]).dishes[0]!;
      return { unclear, reason };
    };
    const shots = [shot("a.jpg", FOCUS)];
    expect(verdict({ shots })).toEqual({ unclear: true, reason: FOCUS });
    for (const suitable of [true, null])
      expect(verdict({ shots, decision: decision("a.jpg", suitable) })).toEqual(
        { unclear: false, reason: null },
      );
    expect(
      verdict({ shots, decision: decision("a.jpg", false, " lid on ") }),
    ).toEqual({ unclear: true, reason: "lid on" });
    expect(
      verdict({ shots: [shot("a.jpg")], decision: decision("a.jpg", false) }),
    ).toEqual({ unclear: true, reason: null });
  });

  test("reads the paths of any platform", () => {
    const windows = { ...shot("x"), path: "C:\\plates\\IMG_1.JPG" };
    expect(read([{ shots: [windows] }]).dishes[0]!.filename).toBe("IMG_1.JPG");
  });

  test("refuses anything else", () => {
    for (const text of [
      "",
      "[]",
      "{}",
      JSON.stringify({ dishes: [{ shots: [] }], skipped: [] }),
      JSON.stringify({
        dishes: [
          { shots: [shot("a.jpg")], decision: decision("other.jpg", true) },
        ],
        skipped: [],
      }),
    ])
      expect(readPhotoBatch(text)).toBeNull();
  });
});

describe("using a batch", () => {
  const batch = read(
    [
      { shots: [shot("IMG_9.jpg"), shot("IMG_8.jpg")] },
      { shots: [shot("IMG_2.jpg")] },
    ],
    [{ path: "/home/lab/plates/notes.png", reason: "no dish found" }],
  );

  test("puts files in the order of the dishes and passes over the rest", () => {
    const { used, passedOver } = sortByBatch(
      batch,
      files("img_2.JPG", "IMG_8.jpg", "loose.jpg", "IMG_9.jpg", "notes.png"),
    );
    expect(used).toEqual(files("IMG_9.jpg", "img_2.JPG", "loose.jpg"));
    expect(passedOver).toEqual(files("IMG_8.jpg", "notes.png"));
  });

  test("finds a photograph whichever way its name was stored", () => {
    const accented = read([{ shots: [shot("é.jpg".normalize("NFD"))] }]);
    expect(dishPhotoNamed(accented, "É.JPG")?.order).toBe(0);
    expect(dishPhotoNamed(accented, "e.jpg")).toBeUndefined();
  });

  test("lets a record read later decide", () => {
    const reviewed = read([
      {
        shots: [shot("IMG_9.jpg"), shot("IMG_8.jpg")],
        decision: decision("IMG_8.jpg", true),
      },
      { shots: [shot("IMG_20.jpg")] },
    ]);
    const joined = joinBatches(batch, reviewed);
    expect(
      joined.dishes.map(({ filename, order }) => [filename, order]),
    ).toEqual([
      ["IMG_2.jpg", 0],
      ["IMG_8.jpg", 1],
      ["IMG_20.jpg", 2],
    ]);
    expect(joined.repeats).toEqual(["/home/lab/plates/IMG_9.jpg"]);
    expect(joined.skipped).toEqual(["/home/lab/plates/notes.png"]);
    expect(clashingPaths(joined)).toEqual([]);
  });
});

describe("photographs that arrive under one name", () => {
  const at = (path: string) => ({ ...shot("x"), path });

  test("are told by their folders, in one record or across two", () => {
    const left = read([{ shots: [at("/lab/left/A.jpg")] }]);
    const right = read([{ shots: [at("/lab/right/a.jpg")] }]);
    expect(clashingPaths(left)).toEqual([]);
    // Neither decides for the other: they are different photographs.
    const joined = joinBatches(left, right);
    expect(joined.dishes).toHaveLength(2);
    expect(clashingPaths(joined)).toEqual(["left/A.jpg", "right/a.jpg"]);
    expect(
      clashingPaths(
        read(
          [{ shots: [at("C:\\lab\\left\\A.jpg"), at("C:\\lab\\b.jpg")] }],
          [{ path: "C:\\lab\\right\\A.JPG" }],
        ),
      ),
    ).toEqual(["left/A.jpg", "right/A.JPG"]);
  });

  test("include one the record names twice", () => {
    const twice = read([
      { shots: [at("/lab/A.jpg")] },
      { shots: [at("/lab/A.jpg")] },
    ]);
    expect(clashingPaths(twice)).toEqual(["A.jpg", "A.jpg"]);
  });

  test("are files only where the record names one of them", () => {
    const batch = read([{ shots: [at("/lab/A.jpg")] }]);
    expect(
      clashingFiles(batch, ["A.jpg", "loose.jpg", "a.JPG", "loose.jpg"]),
    ).toEqual(["A.jpg", "a.JPG"]);
    expect(clashingFiles(batch, ["A.jpg", "loose.jpg"])).toEqual([]);
  });
});
