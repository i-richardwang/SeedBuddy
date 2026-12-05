# Images

Uploaded JPEG, PNG, and TIFF files canonicalize to oriented, opaque sRGB AVIF stored once by SHA-256 digest.

- **Limits**: Browser uploads resize JPEG/PNG >26 MP (`MAX_UPLOADED_IMAGE_PIXELS`) client-side into upright sRGB JPEG; images ≤26 MP upload unmodified. The server enforces `MAX_SOURCE_IMAGE_PIXELS` on direct uploads (TIFF, Agent API); canonical transfer limit is 64 MiB.

## Dish analysis

Runs in a lazy per-process worker thread via pinned OpenCV.js 4.12 WASM on a ≤1200 px RGB thumbnail of the stored AVIF, persisting to `images.dish_analysis` (circle found / `null` circle = analyzed, no dish, not retried / `null` analysis = pending).

For a dish-area model the inspector shows the detected circle and its 15% margin. Drag the center or radius handle and save to store a manual circle in `images.dish_override`. Use full image stores an explicit full-frame override. Automatic maintenance writes only its analysis and attempt timestamp. Reset clears the override and queues fresh detection. Annotation runs, training snapshots and inference assignments freeze the effective coverage when they are prepared.

Hough parameters and coverage margin live in `src/seedctl/contracts/dish-recipe.json` (shared with Python, 1 px thumbnail radius tolerance between Sharp Lanczos3 and OpenCV `INTER_AREA`). Analysis identity hashes detection parameters, preprocessing, and an explicit implementation revision (excluding dependency versions and coverage margin).

## Maintenance

`web/scripts/maintenance.ts` runs three independent loops (1 min backoff on infra errors without stopping siblings):
- Inference reconciliation (10 s)
- Dish analysis (30 s, ≤2 images serially per pass)
- Blob collection (1 h)

Analysis prioritizes never-attempted images then oldest eligible attempts (15 min cooldown) via short `FOR UPDATE SKIP LOCKED` claims; decoding holds no DB locks, and writes fence on `dish_analysis_attempted_at`. Missing/corrupt images fail individually without triggering infra backoff.

Manual sweep (`bun run images:analyze [batch-size]`, default 100, max 1000) uses a fixed cutoff timestamp, prints `examined = completed + failed + skipped`, and exits nonzero on image failures or interruption.

## Previews and processing

- Previews generate lazily and GC alongside source images.
- `images/processing.ts` caps Sharp concurrency at 2 and serializes large-image operations (1 per process) before decoding originals. Bundled entry points default `SEEDBUDDY_IMAGE_ANALYSIS_URL` to the adjacent `dish-thread.js`.
