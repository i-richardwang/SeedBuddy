import { expect, test } from "bun:test";

import { storeRootedBlob } from "./rooted";
import { blobExists, createS3BlobStore, removeBlob } from "./store";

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

test("storeRootedBlob retries and succeeds when S3 putImmutable hits a 412->404 GC race", async () => {
  let puts = 0;
  let stored: Uint8Array<ArrayBuffer> | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "PUT") {
        puts++;
        // First PUT sees an orphan still present (412), which GC sweeps before GET runs.
        if (puts === 1) return new Response(null, { status: 412 });
        stored = new Uint8Array(await request.arrayBuffer());
        return new Response(null, { status: 200 });
      }
      if (request.method === "GET") {
        if (!stored) return new Response(null, { status: 404 });
        return new Response(stored, { status: 200 });
      }
      if (request.method === "HEAD") {
        if (!stored) return new Response(null, { status: 404 });
        return new Response(null, {
          status: 200,
          headers: { "content-length": String(stored.byteLength) },
        });
      }
      return new Response(null, { status: 500 });
    },
  });
  try {
    const store = createS3BlobStore({
      endpoint: server.url.origin,
      bucket: "test-bucket",
      maxAttempts: 1,
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    });
    let commits = 0;
    const result = await storeRootedBlob(
      "rooted/s3-swept",
      contents,
      async (confirm) => {
        await confirm();
        commits++;
        return "committed";
      },
      store,
    );
    expect(result).toBe("committed");
    expect({ puts, commits }).toEqual({ puts: 2, commits: 1 });
    expect(await store.read("rooted/s3-swept")).toEqual(contents);
  } finally {
    server.stop(true);
  }
});
