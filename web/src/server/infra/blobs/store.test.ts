import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";

import {
  type BlobStore,
  createMemoryBlobStore,
  createS3BlobStore,
  ImmutableBlobConflictError,
  SweptBlobError,
} from "./store";

async function contents(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

async function assertBlobStoreContract(store: BlobStore): Promise<void> {
  const prefix = `contracts/${randomUUID()}`;
  const first = `${prefix}/first`;
  const second = `${prefix}/second`;
  try {
    expect(await store.read(first)).toBeNull();
    expect(await store.open(first)).toBeNull();

    await store.putImmutable(first, "alpha");
    await store.putImmutable(first, "alpha");
    await expect(store.putImmutable(first, "different")).rejects.toBeInstanceOf(
      ImmutableBlobConflictError,
    );
    const stored = await store.read(first);
    if (!stored) throw new Error("immutable blob disappeared");
    expect(new TextDecoder().decode(stored)).toBe("alpha");
    stored[0] = 0;
    expect(await store.read(first)).toEqual(new TextEncoder().encode("alpha"));

    await store.putImmutable(second, "beta");
    expect(await store.list(prefix)).toEqual([first, second]);
    expect(await store.listEntries(prefix)).toEqual(
      expect.arrayContaining([
        { key: first, lastModified: expect.any(Date) },
        { key: second, lastModified: expect.any(Date) },
      ]),
    );
    const opened = await store.open(second);
    expect(opened?.size).toBe(4);
    expect(opened && (await contents(opened.stream))).toBe("beta");

    await store.remove(first);
    expect(await store.exists(first)).toBeFalse();
    expect(await store.list(prefix)).toEqual([second]);
    await expect(store.putImmutable("../invalid", "x")).rejects.toThrow(
      /Invalid blob key/,
    );
  } finally {
    await Promise.all([store.remove(first), store.remove(second)]);
  }
}

test("memory blob store obeys the immutable object contract", async () => {
  await assertBlobStoreContract(createMemoryBlobStore());
});

test("S3 putImmutable throws SweptBlobError when a 412 object disappears before GET", async () => {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      seen.push(request.method);
      if (request.method === "PUT") return new Response(null, { status: 412 });
      if (request.method === "GET") return new Response(null, { status: 404 });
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
    await expect(
      store.putImmutable("images/swept", "payload"),
    ).rejects.toBeInstanceOf(SweptBlobError);
    expect(seen).toEqual(["PUT", "GET"]);
  } finally {
    server.stop(true);
  }
});

test("S3 blob store aborts requests that exceed requestTimeout", async () => {
  const pending: (() => void)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Promise<Response>((resolve) => {
        pending.push(() => resolve(new Response(null, { status: 200 })));
      });
    },
  });
  try {
    const store = createS3BlobStore({
      endpoint: server.url.origin,
      bucket: "test-bucket",
      requestTimeoutMs: 75,
      socketTimeoutMs: 75,
      maxAttempts: 1,
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    });
    await expect(store.exists("images/hang")).rejects.toThrow(
      /requestTimeout|TimeoutError|timed out/i,
    );
  } finally {
    for (const release of pending) release();
    server.stop(true);
  }
});

test("S3 blob store allows putImmutable uploads to outlast requestTimeout while socket stays active", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      await Bun.sleep(100);
      return new Response(null, { status: 200 });
    },
  });
  try {
    const store = createS3BlobStore({
      endpoint: server.url.origin,
      bucket: "test-bucket",
      requestTimeoutMs: 40,
      socketTimeoutMs: 500,
      maxAttempts: 1,
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    });
    await expect(
      store.putImmutable("model-weights/slow-upload", "payload"),
    ).resolves.toBeUndefined();
  } finally {
    server.stop(true);
  }
});

const s3Endpoint = process.env.SEEDBUDDY_TEST_S3_ENDPOINT;
const s3Bucket = process.env.SEEDBUDDY_TEST_S3_BUCKET;
if (
  process.env.SEEDBUDDY_REQUIRE_S3_CONTRACT === "1" &&
  (!s3Endpoint || !s3Bucket)
) {
  throw new Error(
    "The required S3 contract needs SEEDBUDDY_TEST_S3_ENDPOINT and SEEDBUDDY_TEST_S3_BUCKET",
  );
}
const s3Test = s3Endpoint && s3Bucket ? test : test.skip;

s3Test("S3 blob store obeys the immutable object contract", async () => {
  const store = createS3BlobStore({
    endpoint: s3Endpoint!,
    bucket: s3Bucket!,
  });
  await store.reach();
  await assertBlobStoreContract(store);
});
