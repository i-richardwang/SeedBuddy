import { expect, test } from "bun:test";

import { storeRootedBlob } from "./rooted";
import { blobExists, removeBlob } from "./store";

const contents = new TextEncoder().encode("rooted");

test("a blob swept before its commit is stored again and committed once", async () => {
  const key = "rooted/swept-once";
  let commits = 0;
  let entered = 0;
  const result = await storeRootedBlob(key, contents, async (confirm) => {
    if (++entered === 1) await removeBlob(key);
    await confirm();
    commits++;
    return "committed";
  });
  expect(result).toBe("committed");
  expect({ entered, commits }).toEqual({ entered: 2, commits: 1 });
  expect(await blobExists(key)).toBeTrue();
});

test("a blob that keeps disappearing is never committed", async () => {
  const key = "rooted/swept-always";
  let entered = 0;
  await expect(
    storeRootedBlob(key, contents, async (confirm) => {
      entered++;
      await removeBlob(key);
      await confirm();
    }),
  ).rejects.toThrow(/swept/);
  expect(entered).toBe(3);
});

test("a refused commit is not tried again", async () => {
  let entered = 0;
  await expect(
    storeRootedBlob("rooted/refused", contents, async () => {
      entered++;
      throw new Error("refused");
    }),
  ).rejects.toThrow("refused");
  expect(entered).toBe(1);
});
