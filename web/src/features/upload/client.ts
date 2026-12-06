import { imageRefSchema } from "../../domain/images/schema";
import { parseHttpJson } from "../../lib/http/json";
import { m } from "../../paraglide/messages";
import type { StorePhoto } from "./photos-on-hand";
import { reducedForUpload } from "./reduce";

function send(
  source: Blob,
  onProgress: (ratio: number) => void,
  signal: AbortSignal,
): Promise<{ digest: string }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.open("POST", "/api/images");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    };
    request.upload.onload = () => {
      onProgress(1);
    };
    request.onload = () => {
      signal.removeEventListener("abort", abort);
      try {
        resolve(
          parseHttpJson(request.responseText, request.status, imageRefSchema),
        );
      } catch (error) {
        reject(error);
      }
    };
    request.onerror = () => {
      signal.removeEventListener("abort", abort);
      reject(new Error(m.upload_not_completed()));
    };
    request.onabort = () => {
      signal.removeEventListener("abort", abort);
      reject(new Error(m.upload_cancelled()));
    };
    request.send(source);
  });
}

export const storePhoto: StorePhoto = async (file, onProgress, signal) => {
  const source = await reducedForUpload(file);
  signal.throwIfAborted();
  return send(source, onProgress, signal);
};
