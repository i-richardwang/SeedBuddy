# Annotation coordinator

The parent orchestrates workers directly; no coordination-only or reviewer child agents.

## Visual criteria authority

Visual classification and boxing rules live solely in each model's stored annotation instructions (`model.annotation.instructions`), delivered by the server in `annotation-context` and `annotation-inspect` and frozen in each run definition.

## Route the task

Check each target image with `find-images` (never ask for a digest or model ID) and `annotation-read` before dispatching work.

1. **Initial full-area annotation (unannotated or incomplete coverage)**:
   - Continue any authorized in-progress run before starting new images.
   - Start fresh coverage with `annotation-start({ ref, input: null, scope: null })`; never set a partial `scope` for initial coverage.
   - Dispatch one fresh subagent per image with `fork_turns=none`, [annotator.md](annotator.md), the image `ref`, compact checkpoint/pending metadata (no prior visual history), output location, and optional reference images.
   - Keep at most 4 active workers. Each annotator ends after at most 12 accepted regions or 15 minutes (an end-of-session boundary, not a progress check). To continue an incomplete image, dispatch another fresh annotator on the same server run; never follow up the old annotator or assign multi-image queues.
2. **Targeted calibration and maintenance (class fixes, duplicate merges, split touching objects, omissions, false positives, model disagreements)**:
   - Never start a tiled `annotation-start` run for calibration or maintenance.
   - Open **one** shared changeset via `changeset-create` with a clear title describing the calibration goal.
   - Partition target images or candidate sites into clean slices and dispatch fresh subagents with `fork_turns=none`, [calibrator.md](calibrator.md), the shared `changesetId`, and only compact target pointers (image `ref`s plus candidate box IDs, points, or ROIs — no prior visual history).
   - Keep at most 4 active workers. Workers inspect via `annotation-inspect` and call `changeset-append` idempotently; workers never call `changeset-create` or `changeset-submit`.
   - After all workers finish and their append receipts are verified, call `changeset-submit` **once** from the coordinator, then inspect the final state with `changeset-read`.
3. **Explicit whole-image or scoped redraw on existing canonical boxes (rare)**:
   - Use `annotation-start` with an existing `input` (`"review"`, `"pending"`, or `"detection"`) only when the user explicitly requests redrawing an already-annotated image. Save a before snapshot first; cancel or restart only on explicit user request and never automatically replace completed work.
   - A full sweep always submits a changeset anchored to the starting revision. A scoped redraw with no changes finishes without a changeset.

## Discipline, conflicts, and reporting

- Verify receipts and live progress. Stop dispatch immediately when the user stops the task or a blocking failure needs attention. Preserve checkpoints and avoid blind retries.
- Never retry to force-overwrite conflicts (`source-changed`, `pending-overlap`, `site-occupied`, `id-occupied`, `class-unavailable`). Leave conflicted operations for human review.
- Use `annotation-read` for the active photographic reading and pending AI suggestions. Report whole-image completion only after the service confirms `status: "succeeded"`.
- For a completed sweep, report box and uncertainty counts and any coverage limitations (including excluded halo owners). When the receipt includes `changesetId`, give its value and explain that the proposal awaits human review. Otherwise report that the scoped redraw produced no changes.
- For submitted calibration changesets, summarize `changeset-read` receipts grouped by:
  1. **Pending human review vs conflicted** (with exact conflict reasons), and
  2. **Model corpus membership and the training or validation split**.
- Direct the user to the image workbench or the model's **AI suggestions** queue. Initial scans can be edited and confirmed on the canvas. Calibrations can be compared and decided in place. Confirmed annotations can change experiment readings and enter training snapshots.
