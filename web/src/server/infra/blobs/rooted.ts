import {
  type BlobStore,
  blobExists,
  putImmutableBlob,
  SweptBlobError,
} from "./store";

const ATTEMPTS = 3;

type RootedBlobStore = Pick<BlobStore, "putImmutable" | "exists">;

const defaultStore: RootedBlobStore = {
  putImmutable: putImmutableBlob,
  exists: blobExists,
};

/**
 * Stores a blob and commits the row that roots it. The upload stays outside the transaction, so
 * a collector may sweep an older orphan with the same key in between. `commit` must take the lock
 * it shares with that collector and then await `confirm`: a blob found missing rolls the
 * transaction back, and the upload and the commit start over. What commits always has its blob.
 */
export async function storeRootedBlob<T>(
  key: string,
  contents: Uint8Array,
  commit: (confirm: () => Promise<void>) => Promise<T>,
  store: RootedBlobStore = defaultStore,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      await store.putImmutable(key, contents);
      return await commit(async () => {
        if (!(await store.exists(key)))
          throw new SweptBlobError(`Blob ${key} was swept before its commit`);
      });
    } catch (error) {
      if (!(error instanceof SweptBlobError) || attempt === ATTEMPTS)
        throw error;
    }
  }
}
