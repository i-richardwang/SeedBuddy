import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  paginateListObjectsV2,
  S3Client,
} from "@aws-sdk/client-s3";

export interface BlobEntry {
  key: string;
  lastModified?: Date;
}

export interface BlobStore {
  read(key: string): Promise<Uint8Array | null>;
  open(key: string): Promise<OpenBlob | null>;
  putImmutable(key: string, contents: Uint8Array | string): Promise<void>;
  exists(key: string): Promise<boolean>;
  listEntries(prefix: string): Promise<BlobEntry[]>;
  list(prefix: string): Promise<string[]>;
  remove(key: string): Promise<void>;
  reach(): Promise<void>;
}

export interface OpenBlob {
  stream: ReadableStream<Uint8Array>;
  size: number;
}

const BLOB_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

function assertKey(key: string): string {
  if (!BLOB_KEY.test(key) || key.split("/").includes("..")) {
    throw new Error(`Invalid blob key: ${key}`);
  }
  return key;
}

const MEMORY_URL = "memory://";

function open(): BlobStore {
  const endpoint = process.env.SEEDBUDDY_BLOB_ENDPOINT;
  if (!endpoint) {
    throw new Error("SEEDBUDDY_BLOB_ENDPOINT is required");
  }
  if (endpoint === MEMORY_URL) return createMemoryBlobStore();
  const bucket = process.env.SEEDBUDDY_BLOB_BUCKET;
  if (!bucket) throw new Error("SEEDBUDDY_BLOB_BUCKET is required");
  return createS3BlobStore({ endpoint, bucket });
}

let store: BlobStore | undefined;

function blobs(): BlobStore {
  store ??= open();
  return store;
}

export function reachBlobStore(): Promise<void> {
  return blobs().reach();
}

export class ImmutableBlobConflictError extends Error {}

export class SweptBlobError extends Error {}

function bytes(contents: Uint8Array | string): Uint8Array {
  return typeof contents === "string"
    ? new TextEncoder().encode(contents)
    : new Uint8Array(contents);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && Buffer.from(left).equals(right)
  );
}

function conflict(key: string): ImmutableBlobConflictError {
  return new ImmutableBlobConflictError(
    `Blob ${key} already exists with different contents`,
  );
}

export function createMemoryBlobStore(): BlobStore {
  const objects = new Map<string, Uint8Array>();
  const modified = new Map<string, Date>();
  return {
    async read(key) {
      const stored = objects.get(assertKey(key));
      return stored ? new Uint8Array(stored) : null;
    },
    async open(key) {
      const stored = objects.get(assertKey(key));
      if (!stored) return null;
      const content = new Uint8Array(stored);
      return { stream: bytesStream(content), size: content.byteLength };
    },
    async putImmutable(key, contents) {
      // Copy buffer so subsequent caller mutations cannot affect stored bytes.
      const validKey = assertKey(key);
      const content = bytes(contents);
      const existing = objects.get(validKey);
      if (existing) {
        if (!sameBytes(existing, content)) throw conflict(validKey);
        return;
      }
      objects.set(validKey, content);
      modified.set(validKey, new Date());
    },
    async exists(key) {
      return objects.has(assertKey(key));
    },
    async listEntries(prefix) {
      return (await this.list(prefix)).map((key) => ({
        key,
        lastModified: modified.get(key)!,
      }));
    },
    async list(prefix) {
      return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    },
    async remove(key) {
      objects.delete(assertKey(key));
      modified.delete(key);
    },
    async reach() {},
  };
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const LIST_PAGE_KEYS = 1000;

function statusOf(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
    ?.httpStatusCode;
}

function absent(error: unknown): boolean {
  return statusOf(error) === 404;
}

function unreachable(store: string, error: unknown): Error {
  const status = statusOf(error);
  const reason = status
    ? `answered ${status}`
    : `could not be reached (${error instanceof Error ? error.message : String(error)})`;
  return new Error(`Blob store ${store} ${reason}`, { cause: error });
}

const S3_CONNECTION_TIMEOUT_MS = 5_000;
const S3_REQUEST_TIMEOUT_MS = 30_000;
const S3_SOCKET_TIMEOUT_MS = 30_000;

interface S3BlobStoreOptions {
  endpoint: string;
  bucket: string;
  connectionTimeoutMs?: number;
  requestTimeoutMs?: number;
  socketTimeoutMs?: number;
  maxAttempts?: number;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

export function createS3BlobStore(options: S3BlobStoreOptions): BlobStore {
  const { bucket, endpoint, region } = s3Configuration(options);
  // Use path-style addressing so single-host S3 endpoints do not need wildcard DNS.
  const client = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    ...(options.maxAttempts !== undefined
      ? { maxAttempts: options.maxAttempts }
      : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
    requestHandler: {
      connectionTimeout:
        options.connectionTimeoutMs ?? S3_CONNECTION_TIMEOUT_MS,
      requestTimeout: options.requestTimeoutMs ?? S3_REQUEST_TIMEOUT_MS,
      socketTimeout: options.socketTimeoutMs ?? S3_SOCKET_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });

  async function get(key: string) {
    try {
      const object = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: assertKey(key) }),
      );
      if (!object.Body) throw new Error(`Blob ${key} has no body`);
      return { ...object, Body: object.Body };
    } catch (error) {
      if (absent(error)) return null;
      throw error;
    }
  }

  return {
    async read(key) {
      const object = await get(key);
      if (!object) return null;
      return object.Body.transformToByteArray();
    },
    async open(key) {
      const object = await get(key);
      if (!object) return null;
      const size = object.ContentLength;
      if (size === undefined || !Number.isSafeInteger(size) || size < 0)
        throw new Error(`Blob ${key} has no valid content length`);
      return { stream: object.Body.transformToWebStream(), size };
    },
    async putImmutable(key, contents) {
      const validKey = assertKey(key);
      const content = bytes(contents);
      const request = new PutObjectCommand({
        Bucket: bucket,
        Key: validKey,
        Body: content,
        ContentLength: content.byteLength,
        IfNoneMatch: "*",
      });
      // Large weight uploads (up to 512 MiB) can take >30s while actively streaming;
      // rely on connectionTimeout + socketTimeout for stalled uploads instead of a wall-clock cap.
      const putOptions = { requestTimeout: 0 };
      try {
        await client.send(request, putOptions);
        return;
      } catch (error) {
        let failure = error;
        if (statusOf(error) === 409) {
          try {
            await client.send(request, putOptions);
            return;
          } catch (retryError) {
            failure = retryError;
          }
        }
        if (statusOf(failure) !== 412) throw failure;
      }
      const existing = await get(validKey);
      if (!existing)
        throw new SweptBlobError(`Blob ${validKey} disappeared after upload`);
      const stored = await existing.Body.transformToByteArray();
      if (!sameBytes(stored, content)) throw conflict(validKey);
    },
    async exists(key) {
      try {
        await client.send(
          new HeadObjectCommand({ Bucket: bucket, Key: assertKey(key) }),
        );
        return true;
      } catch (error) {
        if (absent(error)) return false;
        throw error;
      }
    },
    async list(prefix) {
      return (await this.listEntries(prefix)).map((entry) => entry.key).sort();
    },
    async listEntries(prefix) {
      const entries: BlobEntry[] = [];
      const pages = paginateListObjectsV2(
        { client, pageSize: LIST_PAGE_KEYS },
        { Bucket: bucket, Prefix: prefix },
      );
      for await (const page of pages) {
        for (const object of page.Contents ?? []) {
          if (!object.Key) throw new Error("Listed blob has no key");
          entries.push({ key: object.Key, lastModified: object.LastModified });
        }
      }
      return entries;
    },
    async remove(key) {
      await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: assertKey(key) }),
      );
    },
    async reach() {
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (error) {
        throw unreachable(`${endpoint}/${bucket}`, error);
      }
    },
  };
}

interface S3Configuration {
  bucket: string;
  endpoint: string;
  region: string;
}

function s3Configuration(options: S3BlobStoreOptions): S3Configuration {
  let parsed: URL;
  try {
    parsed = new URL(options.endpoint);
  } catch {
    throw new Error("SEEDBUDDY_BLOB_ENDPOINT is not a URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported blob store endpoint scheme: ${parsed.protocol}//`,
    );
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !["", "/"].includes(parsed.pathname)
  ) {
    throw new Error("SEEDBUDDY_BLOB_ENDPOINT must name only an HTTP(S) origin");
  }
  if (options.bucket.includes("/")) {
    throw new Error("SEEDBUDDY_BLOB_BUCKET must name exactly one bucket");
  }
  return {
    bucket: options.bucket,
    endpoint: parsed.origin,
    region: process.env.AWS_REGION ?? "us-east-1",
  };
}

export async function requireBlob(key: string): Promise<Uint8Array> {
  const bytes = await blobs().read(key);
  if (!bytes) throw new Error(`Missing blob: ${key}`);
  return bytes;
}

export function readBlob(key: string): Promise<Uint8Array | null> {
  return blobs().read(key);
}

export function openBlob(key: string): Promise<OpenBlob | null> {
  return blobs().open(key);
}

export function blobExists(key: string): Promise<boolean> {
  return blobs().exists(key);
}

export function putImmutableBlob(
  key: string,
  contents: Uint8Array | string,
): Promise<void> {
  return blobs().putImmutable(key, contents);
}

export function listBlobEntries(prefix: string): Promise<BlobEntry[]> {
  return blobs().listEntries(prefix);
}

export function listBlobs(prefix: string): Promise<string[]> {
  return blobs().list(prefix);
}

export function removeBlob(key: string): Promise<void> {
  return blobs().remove(key);
}
