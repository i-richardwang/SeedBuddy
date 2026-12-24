# Images

Uploaded JPEG, PNG, and TIFF files canonicalize to oriented, opaque sRGB AVIF stored once by SHA-256 digest.

- **Limits**: Browser uploads resize JPEG/PNG >26 MP (`MAX_UPLOADED_IMAGE_PIXELS`) client-side into upright sRGB JPEG; images ≤26 MP upload unmodified. The server enforces `MAX_SOURCE_IMAGE_PIXELS` on direct uploads (TIFF, Agent API); canonical transfer limit is 64 MiB.

Upload writes the immutable canonical bytes before opening the metadata transaction. The server queues new images for background dish analysis. Uploading an existing digest refreshes its retention time and preserves its analysis and framing override. The upload returns without blocking on dish detection or generating a preview.

## Dish analysis

Runs in a lazy per-process worker thread via pinned OpenCV.js 4.12 WASM on a ≤1200 px RGB thumbnail of the stored AVIF, persisting to `images.dish_analysis` with its framing key in `images.dish_framing_digest` (circle found / `null` circle = analyzed, no dish, not retried / `null` analysis = pending).

For a dish-area model, the inspector shows the detected circle and its 15% margin. Drag the center or radius handle and save to store a manual circle in `images.dish_override`. **Use full image** stores an explicit full-frame override. Automatic analysis skips images with a framing override. **Re-detect automatically** clears the override and the previous analysis, then queues the image for detection. Saving or resetting the framing updates only the image and its framing key. Dish-area detections made under another key stop counting, and demand queues new ones. Confirmed annotations and archived experiments are unaffected. Restoring an earlier framing makes its stored detection count again if none has replaced it. Inference demand gates dish-area runnable versions until framing is ready (`dish_override` or current-recipe `dish_analysis`). Annotation runs and training runs settle pending dish analysis on demand outside the transaction before freezing coverage.

Hough parameters and coverage margin live in `src/seedctl/contracts/dish-recipe.json` (shared with Python, 1 px thumbnail radius tolerance between Sharp Lanczos3 and OpenCV `INTER_AREA`). Analysis identity hashes detection parameters, preprocessing, and an explicit implementation revision (excluding dependency versions and coverage margin).

## Maintenance

`web/scripts/maintenance.ts` runs five independent loops (1 min backoff on infra errors without stopping siblings):
- Inference reconciliation (10 s)
- Dish analysis (10 s, up to 5 batches of 20 images per pass)
- Model samples (60 s): photos of [sample sources](domain.md#sample-sync) that have not joined yet, and dishes on both sides of a split
- Blob collection (1 h)
- Idle annotation run cancellation (5 min, after 2 h idle)

Unclaimed image rows expire after 24 hours. The blob sweep skips objects less than five minutes old and looks up live digests in batches of 500. For each remaining candidate it rechecks the database under the image lock before deleting orphan objects. Region paths include the dish recipe and a separate layout/renderer hash. Old recipe directories can be removed even when the source image is live.

Analysis prioritizes never-attempted images then oldest eligible attempts (15 min cooldown) via short `FOR UPDATE SKIP LOCKED` claims; decoding holds no DB locks, and writes fence on `dish_analysis_attempted_at`. Missing/corrupt images fail individually without triggering infra backoff.

Manual sweep (`bun run images:analyze [batch-size]`, default 100, max 1000) uses a fixed cutoff timestamp, prints `examined = completed + failed + skipped`, and exits nonzero on image failures or interruption.

## Previews and processing

- The first preview request encodes the full frame as AVIF at effort 0, with a maximum edge of 2048 pixels. Subsequent requests reuse the stored preview.
- `images/processing.ts` caps Sharp concurrency at 2 and serializes large-image operations (1 per process) before decoding originals. Bundled entry points default `SEEDBUDDY_IMAGE_ANALYSIS_URL` to the adjacent `dish-thread.js`.
