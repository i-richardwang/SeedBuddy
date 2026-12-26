import { expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import sharp from "sharp";

import { database, transaction } from "../infra/db/client";
import { images } from "../infra/db/schema";
import { analyzedWithDish, FIXTURE_DISH, storeTexts } from "../testing/images";
import {
  createImageAnalyzer,
  dishCircleSql,
  dishFramingDigest,
  imageDishState,
  resolveDishCoverage,
} from "./analysis";
import * as analysisMaintenance from "./analysis-maintenance";
import { DISH_RECIPE_ID } from "./dish-recipe";
import { resetImageDishOverride, setImageDishOverride } from "./framing";
import { canonicalize } from "./ingest";
import { requireStoredImage } from "./records";

async function image() {
  const pixels = Buffer.alloc(1600 * 1000 * 3);
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = (i * 13 + Math.floor(i / 4800)) % 256;
  const source = await sharp(pixels, {
    raw: { width: 1600, height: 1000, channels: 3 },
  })
    .png()
    .toBuffer();
  return canonicalize(source);
}

test("analysis uses canonical thumbnail pixels and stores only recipe and source geometry", async () => {
  const canonical = await image();
  const analyze = createImageAnalyzer(async ({ pixels, width, height }) => {
    expect([width, height]).toEqual([1200, 750]);
    expect(pixels.byteLength).toBe(width * height * 3);
    const decoded = await sharp(canonical.bytes).raw().toBuffer();
    const expected = await sharp(decoded, {
      raw: { width: canonical.width, height: canonical.height, channels: 3 },
    })
      .resize(width, height, { kernel: "lanczos3" })
      .raw()
      .toBuffer();
    expect(pixels).toEqual(expected);
    return { x: 600, y: 375, radius: 300 };
  });
  const analysis = await analyze(canonical);
  expect(analysis).toEqual({
    recipe: DISH_RECIPE_ID,
    circle: { x: 800, y: 500, radius: 400 },
  });
  expect(
    resolveDishCoverage({ ...canonical, dishAnalysis: analysis }).coverage
      ?.margin,
  ).toBe(0.15);
});

test("no candidate is completed analysis, failures remain unavailable and stale recipes keep all cores", async () => {
  const canonical = await image();
  const absent = await createImageAnalyzer(async () => null)(canonical);
  expect(absent).toEqual({ recipe: DISH_RECIPE_ID, circle: null });
  let calls = 0;
  const analyze = createImageAnalyzer(async () => {
    if (++calls === 1) throw new Error("temporary runtime failure");
    return { x: 600, y: 375, radius: 300 };
  });
  expect(await analyze(canonical)).toBeNull();
  expect(await analyze(canonical)).not.toBeNull();
  expect(resolveDishCoverage({ ...canonical, dishAnalysis: null })).toEqual({
    coverage: null,
    fallback: "pending",
  });
  expect(resolveDishCoverage({ ...canonical, dishAnalysis: absent })).toEqual({
    coverage: null,
    fallback: "no-candidate",
  });
  expect(
    resolveDishCoverage({
      ...canonical,
      dishAnalysis: {
        recipe: "a".repeat(64),
        circle: { x: 800, y: 500, radius: 400 },
      },
    }),
  ).toEqual({ coverage: null, fallback: "obsolete" });
});

test("framing overrides take precedence over maintenance and reset requests fresh automatic analysis", async () => {
  const [digest] = (await storeTexts(["override-dish"])) as [string];
  const db = await database(),
    image = () => requireStoredImage(digest, db);
  await analyzedWithDish(digest);
  const circle = { x: 15, y: 21, radius: 10 };
  await setImageDishOverride({ digest, override: { kind: "dish", circle } });
  expect((await image()).dishAnalysis?.circle).toEqual(FIXTURE_DISH);
  await analyzedWithDish(digest, { x: 32, y: 32, radius: 22 });
  expect(imageDishState(await image())).toEqual({
    circle,
    status: "manual",
    source: "manual",
  });
  expect(resolveDishCoverage(await image()).coverage).toMatchObject({
    circle,
    margin: 0.15,
  });
  await setImageDishOverride({ digest, override: { kind: "full" } });
  expect(resolveDishCoverage(await image())).toEqual({
    coverage: null,
    fallback: null,
  });
  expect(imageDishState(await image()).status).toBe("disabled");
  await resetImageDishOverride({ digest });
  expect(await image()).toMatchObject({
    dishOverride: null,
    dishAnalysis: null,
    dishAnalysisAttemptedAt: null,
  });
  expect(imageDishState(await image()).status).toBe("pending");
});

test("resetImageDishOverride kicks image analysis only after its transaction commits", async () => {
  const [digest] = (await storeTexts(["override-reset-commit"])) as [string];
  await setImageDishOverride({ digest, override: { kind: "full" } });
  const kick = spyOn(
    analysisMaintenance,
    "kickImageAnalysis",
  ).mockImplementation(() => {});
  try {
    await expect(
      transaction(async (tx) => {
        await resetImageDishOverride({ digest }, tx);
        expect(kick).toHaveBeenCalledTimes(0);
        throw new Error("abort reset");
      }),
    ).rejects.toThrow("abort reset");
    expect(kick).toHaveBeenCalledTimes(0);

    await transaction(async (tx) => {
      await resetImageDishOverride({ digest }, tx);
      expect(kick).toHaveBeenCalledTimes(0);
    });
    expect(kick).toHaveBeenCalledTimes(1);
  } finally {
    kick.mockRestore();
  }
});

test("the database reads the same dish off an image as the application", async () => {
  const [digest] = (await storeTexts(["dish-read-twice"])) as [string];
  const db = await database();
  const set = async (
    dish: Pick<typeof images.$inferInsert, "dishOverride" | "dishAnalysis">,
  ) => {
    const image = { ...(await requireStoredImage(digest, db)), ...dish };
    const known = image.dishOverride ?? image.dishAnalysis;
    await db
      .update(images)
      .set({
        dishOverride: image.dishOverride,
        dishAnalysis: image.dishAnalysis,
        dishFramingDigest: known ? dishFramingDigest(image) : null,
      })
      .where(eq(images.id, digest));
  };
  const agree = async () => {
    const [read] = await db
      .select({ circle: dishCircleSql() })
      .from(images)
      .where(eq(images.id, digest));
    const { circle } = imageDishState(await requireStoredImage(digest, db));
    expect(read!.circle).toEqual(circle);
    return circle;
  };
  const drawn = { x: 15, y: 21, radius: 10 };
  const found = { recipe: DISH_RECIPE_ID, circle: FIXTURE_DISH };
  const none = { dishOverride: null, dishAnalysis: null };
  await set(none);
  expect(await agree()).toBeNull();
  await set({ ...none, dishAnalysis: found });
  expect(await agree()).toEqual(FIXTURE_DISH);
  await set({ ...none, dishAnalysis: { ...found, circle: null } });
  expect(await agree()).toBeNull();
  await set({ ...none, dishAnalysis: { ...found, recipe: "a".repeat(64) } });
  expect(await agree()).toBeNull();
  await set({
    dishOverride: { kind: "dish", circle: drawn },
    dishAnalysis: found,
  });
  expect(await agree()).toEqual(drawn);
  await set({ dishOverride: { kind: "full" }, dishAnalysis: found });
  expect(await agree()).toBeNull();
});
