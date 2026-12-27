# AI annotation

The `annotation` scope on [the MCP endpoint](agent-api.md) enables visual box annotation. SeedBuddy supplies queued images, regional crops, validation, and changeset review; the connected vision agent supplies box predictions.

## Authorization

Authenticate via OAuth 2.1 (audience `<BETTER_AUTH_URL>/api/mcp`, metadata at `/.well-known/oauth-protected-resource/api/mcp`) or an `Image annotation` API key. Request the `annotation` scope. Integrations provides copyable commands and describes the permissions before approval. OAuth access survives browser sign-out. Disconnecting the client revokes its grant.

```bash
claude mcp add --transport http seedbuddy 'https://<workbench>/api/mcp'
codex mcp add seedbuddy --url 'https://<workbench>/api/mcp'
```

## Workflows

The image workbench has three annotation layers.

- **Model detection** is a read-only reference from the selected model version. Compare it on the canvas or explicitly load its boxes into an editable draft.
- **Canonical annotation** contains the user's draft or confirmed boxes. Each commit adds one revision per image, including a scan or a group of calibration changes. Revision history restores an earlier draft or confirmation by appending a revision.
- **AI suggestions** are pending changes from completed sweeps and calibrations. Review them on the image or start with the deduplicated model queue at `/models/$model?tab=review`. An empty pending scan still appears in the queue with zero suggestions. Expand an AI task to inspect its images, step through that task, or revert its applied changes. The experiment review banner steps through pending photos across observation dates.

[Experiment readings](readings.md#precedence) use manual tallies, confirmed annotations, and detections from the experiment’s effective version in that order. New training snapshots include confirmed annotations.

1. **Tiled sweep** (initial full-area coverage or explicit redraws): `annotation-start` → loop `annotation-next` / `annotation-context` / `annotation-view` / `annotation-preview` / `annotation-submit`.
   - At most one active run per `(digest, model)`; settings and coverage freeze at run start. Accepted regions persist durably across conversations; completing the final region submits reviewable changes against the starting revision. Whole-image scans carry a coverage decision even when they contain zero boxes. A scoped redraw with no edits can finish without a changeset.
   - `annotation-next` hands out a pending region and remembers it for five minutes in the serving process, so concurrent agents receive distinct regions. If every pending region was handed out, a retry receives the oldest one. The hint reserves nothing: the first accepted submission wins. Keep the returned task ID when retrying a preview or submission.
   - Coordinates in `annotation-preview` are `[ymin, xmin, ymax, xmax]` normalized `0–1000` relative to `CLEAN`.
2. **Local calibration** (targeted fixes): `annotation-inspect` + `changeset-create` / `changeset-append` / `changeset-submit`.
   - Uses native-resolution crops and original-image pixel coordinates `{ x, y, width, height }`.
   - Pass the `changesetId` from creation to append, read, submit, or cancel. Append returns `opIds`, and list returns a `changesets` array. The author can discard an open batch with `changeset-cancel`. Submission requires at least one image and operation in a calibration batch.
   - `changeset-submit` freezes the batch and evaluates conflicts across pending suggestions. Later edits, decisions, and restores update those conflicts.
3. **Human review**: Edit and confirm a scan as a whole, or reject that scan from the image queue. A pending scan preserves unrelated edits on the current annotation. If a referenced box changed, the workbench shows the conflict and offers rejection before another scan. Confirming a scan makes the image eligible for training and experiment readings. Mod+S converts a scan into a manual draft and records the scan as superseded. Only an explicit rejection records it as rejected. The Checks layer includes uncertain removals and flagged locations, with the reason in the inspector. Calibration decisions preserve whether the image was already confirmed. Direct canvas edits settle affected calibration suggestions.
4. **Accept clear and revert**: Accept clear confirms a pending scan only if the whole scan is clear and the image has no existing boxes or confirmation. Sibling operations in one scan may describe touching seeds. An unresolved full-image scan keeps all calibration suggestions on that image pending. After scan review, clear calibration suggestions can be applied together per image. Batch revert restores an as-is scan only while its confirmation remains the current revision. For calibrations it reverts eligible operations together and skips boxes touched by later revisions.

The model Review tab lists running images with their filename, completed regions, last activity, and a cancellation action. Cancellation discards the run and its previews. Maintenance checks every five minutes for runs idle for two hours. Claims, previews, and accepted regions record activity.

Read `structuredContent` for typed results, including the same `ref: {model, digest}` in `annotation-read` and `annotation-pending`. Visual tools retain their labeled PNG panels.

Built-in MCP prompts (`annotate-initial`, `calibrate-annotations` in `web/src/server/transport/mcp/annotation-prompts.ts`) carry the canonical single-agent tool loops and live schemas. Multi-agent delegation templates live in [`docs/ai-annotation-prompts/`](ai-annotation-prompts/coordinator.md).

## Evidence, dish coverage, and seam collection

- **Evidence & caches**: Returned as MCP PNG image content (clients must pass MCP images to a vision model). Default tiling: 512 px core, 32 px halo, 1× scale, ≤4096 regions. Derived PNGs cache in blob storage (GC'd with source image) and bounded in-memory LRUs (32 MiB evidence, 16 MiB overlays, max 2 concurrent renders).
- **Dish coverage**: Expands stored dish circle radius by 15% (shared with [dish framing](seedctl.md#dish-framing)); wholly outside cores are skipped, pixels/boxes are never clipped, and missing analysis falls back to full image (logged).
- **Seam deduplication**: Each half-open core owns boxes whose centers fall inside it; owned boxes touching internal patch edges are rejected. At run completion, cross-region boxes overlapping at IoU ≥ 0.5 merge into one object (≤1 per region, highest IoU first), preferring retained input → core-owned → unclipped halo; unconfirmed halo-only boxes are dropped. Within-region overlaps are never merged.
- **Idempotency**: Retrying an accepted `annotation-submit` is idempotent; cancelled runs cannot be resumed.
