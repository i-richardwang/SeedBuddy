import { blobExists, putImmutableBlob } from "./store";

const ATTEMPTS = 3;

class SweptBlobError extends Error {}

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
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await putImmutableBlob(key, contents);
    try {
      return await commit(async () => {
        if (!(await blobExists(key)))
          throw new SweptBlobError(`Blob ${key} was swept before its commit`);
      });
    } catch (error) {
      if (!(error instanceof SweptBlobError) || attempt === ATTEMPTS)
        throw error;
    }
  }
}
