import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { storePhoto } from "./client";
import {
  createPhotosOnHand,
  type PhotoOnHand,
  type PhotosOnHand,
  type StoredPhoto,
  type StorePhoto,
} from "./photos-on-hand";

interface Options {
  /** Stored photos to start with. */
  initial?: readonly StoredPhoto[];
  store?: StorePhoto;
  onStored?: (digests: readonly string[]) => void;
}

export interface PhotosOnHandView extends Pick<
  PhotosOnHand,
  "upload" | "take" | "remove" | "retry"
> {
  photos: readonly PhotoOnHand[];
  /** The photos as of now, for work that outlives the render it started in. */
  latest: PhotosOnHand["photos"];
  storing: boolean;
  failed: boolean;
}

export function usePhotosOnHand(options: Options = {}): PhotosOnHandView {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const [onHand] = useState(() =>
    createPhotosOnHand({
      store: (...upload) => (latest.current.store ?? storePhoto)(...upload),
      onStored: (digests) => latest.current.onStored?.(digests),
    }),
  );
  useEffect(() => {
    onHand.take(latest.current.initial ?? []);
    return onHand.stop;
  }, [onHand]);
  const photos = useSyncExternalStore(
    onHand.subscribe,
    onHand.photos,
    onHand.photos,
  );
  return {
    photos,
    latest: onHand.photos,
    upload: onHand.upload,
    take: onHand.take,
    remove: onHand.remove,
    retry: onHand.retry,
    storing: photos.some((photo) => photo.state.status === "storing"),
    failed: photos.some((photo) => photo.state.status === "failed"),
  };
}
