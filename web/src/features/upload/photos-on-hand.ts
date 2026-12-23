import { errorMessage } from "../../ui/errors";

export interface StoredPhoto {
  digest: string;
  filename: string;
  bytes: number;
}

export interface PhotoOnHand {
  id: number;
  filename: string;
  bytes: number;
  state:
    | {
        status: "storing";
        progress: number;
      }
    | { status: "stored"; digest: string }
    | { status: "failed"; reason: string };
}

export type StorePhoto = (
  file: File,
  onProgress: (ratio: number) => void,
  signal: AbortSignal,
) => Promise<{ digest: string }>;

// Two concurrent uploads overlap network transfer with server-side encoding without over-queuing CPU work.
const UPLOAD_LANES = 2;

export interface PhotosOnHand {
  subscribe: (listener: () => void) => () => void;
  photos: () => readonly PhotoOnHand[];
  upload: (files: readonly File[]) => void;
  take: (stored: readonly StoredPhoto[]) => void;
  remove: (id: number) => void;
  retry: (id: number) => void;
  stop: () => void;
}

export function createPhotosOnHand({
  store,
  onStored,
}: {
  store: StorePhoto;
  onStored?: (digests: readonly string[]) => void;
}): PhotosOnHand {
  let photos: readonly PhotoOnHand[] = [];
  let nextId = 1;
  let queue: { id: number; file: File }[] = [];
  let lanes = 0;
  const travelling = new Map<number, AbortController>();
  const failedFiles = new Map<number, File>();
  const listeners = new Set<() => void>();

  const set = (next: readonly PhotoOnHand[]) => {
    photos = next;
    for (const listener of listeners) listener();
  };
  const update = (id: number, state: PhotoOnHand["state"]) => {
    if (!photos.some((photo) => photo.id === id)) return;
    set(photos.map((photo) => (photo.id === id ? { ...photo, state } : photo)));
  };
  const pump = () => {
    while (lanes < UPLOAD_LANES && queue.length > 0) {
      lanes += 1;
      void travel();
    }
  };

  async function travel() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { id, file } = next;
      const upload = new AbortController();
      const { signal } = upload;
      travelling.set(id, upload);
      try {
        const { digest } = await store(
          file,
          (progress) => update(id, { status: "storing", progress }),
          signal,
        );
        if (signal.aborted) continue;
        failedFiles.delete(id);
        update(id, { status: "stored", digest });
        onStored?.([digest]);
      } catch (cause) {
        if (signal.aborted) continue;
        failedFiles.set(id, file);
        update(id, { status: "failed", reason: errorMessage(cause) });
      } finally {
        travelling.delete(id);
      }
    }
    lanes -= 1;
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    photos: () => photos,
    upload: (files) => {
      const added = files.map((file) => ({ id: nextId++, file }));
      set([
        ...photos,
        ...added.map(({ id, file }) => ({
          id,
          filename: file.name,
          bytes: file.size,
          state: { status: "storing", progress: 0 } as const,
        })),
      ]);
      queue.push(...added);
      pump();
    },
    take: (stored) => {
      const held = new Set(
        photos.flatMap(({ state }) =>
          state.status === "stored" ? [state.digest] : [],
        ),
      );
      const fresh = stored.filter(({ digest }) => {
        if (held.has(digest)) return false;
        held.add(digest);
        return true;
      });
      if (fresh.length === 0) return;
      set([
        ...photos,
        ...fresh.map(({ digest, filename, bytes }) => ({
          id: nextId++,
          filename,
          bytes,
          state: { status: "stored", digest } as const,
        })),
      ]);
      onStored?.(fresh.map(({ digest }) => digest));
    },
    remove: (id) => {
      queue = queue.filter((waiting) => waiting.id !== id);
      failedFiles.delete(id);
      travelling.get(id)?.abort();
      set(photos.filter((photo) => photo.id !== id));
    },
    retry: (id) => {
      const file = failedFiles.get(id);
      if (!file) return;
      failedFiles.delete(id);
      update(id, { status: "storing", progress: 0 });
      queue.push({ id, file });
      pump();
    },
    stop: () => {
      queue = [];
      for (const upload of travelling.values()) upload.abort();
      const settled = photos.filter(
        (photo) => photo.state.status !== "storing",
      );
      if (settled.length < photos.length) set(settled);
    },
  };
}

export interface StoredOnHand extends StoredPhoto {
  id: number;
}

export function storedOnHand(photos: readonly PhotoOnHand[]): StoredOnHand[] {
  return photos.flatMap(({ id, filename, bytes, state }) =>
    state.status === "stored"
      ? [{ id, digest: state.digest, filename, bytes }]
      : [],
  );
}
