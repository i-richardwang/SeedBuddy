import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";

import { addPhoto } from "../../functions/photos";
import { storePhoto } from "../upload/client";
import { ImageDropZone, PhotosOnHandList } from "../upload/ImageDropZone";
import { usePhotosOnHand } from "../upload/usePhotosOnHand";

const REFRESH_COALESCE_MS = 400;

export function InboxUpload() {
  const router = useRouter();
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    void router.invalidate();
  }, [router]);

  const scheduleRefresh = useCallback(() => {
    dirtyRef.current = true;
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(flush, REFRESH_COALESCE_MS);
  }, [flush]);

  const onHand = usePhotosOnHand({
    store: async (file, onProgress, signal) => {
      const stored = await storePhoto(file, onProgress, signal);
      signal.throwIfAborted();
      await addPhoto({
        data: { digest: stored.digest, filename: file.name },
      });
      return stored;
    },
    onStored: scheduleRefresh,
  });

  useEffect(() => {
    if (!onHand.storing && dirtyRef.current) {
      flush();
    }
  }, [onHand.storing, flush]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    },
    [],
  );

  const travelling = onHand.photos.filter(
    (photo) => photo.state.status !== "stored",
  );
  return (
    <ImageDropZone
      photos={travelling}
      onUpload={onHand.upload}
      onRemove={onHand.remove}
      disabled={false}
    >
      <PhotosOnHandList
        photos={travelling}
        onRemove={onHand.remove}
        onRetry={onHand.retry}
        disabled={false}
      />
    </ImageDropZone>
  );
}
