# seedctl

Operator CLI and native Worker runtime for [SeedBuddy](../README.md). Runs inference and training Workers, transfers model corpora, and executes local detection/training.

- Background Worker services use `launchd` (macOS only); on Linux and Windows, run foreground Workers with `seedctl worker run`.
- `corpus`, `training`, and `models` commands run on any Python 3.11+ host.

## Install

Install or upgrade from the workbench's bundled wheel (unauthenticated) to match its protocol revision:

```bash
uv tool install --reinstall 'seedctl[yolo] @ https://<workbench>/worker-package/<file>'
```

Install the `yolo` extra on hosts that run inference or training.

Install from source for development or offline CLI use:

```bash
git clone https://github.com/i-richardwang/SeedBuddy.git && cd SeedBuddy
uv tool install --from '.[yolo]' seedctl
```

## Workers

Enroll a Worker on the workbench **Workers** page (or automatically via the [Desktop app](desktop.md)):

```bash
seedctl worker setup mac-studio --server https://<workbench> --device mps --poll-seconds 5
seedctl worker list | status | doctor | logs --follow | start | restart | stop <profile>
```

- `--no-service` skips `launchd` setup (for external supervisors). Tokens save to `~/.seedbuddy/profiles/<profile>/config.toml` (`0600`); LaunchAgent plists contain no credentials.
- **Protocol & refusals**: Workers make outbound requests only with `SeedBuddy-Worker-Protocol`. `426` (`incompatible`), `401` (`unenrolled`), and `403` (`suspended`) stop the Worker without retrying. Upgrade order: stop Workers → deploy workbench → reinstall wheel → restart Workers.
- **Keeping work**: A Worker heartbeats every 20 seconds while it trains or runs inference, and names that work. The workbench answers whether the session still holds it. When a run is paused or cancelled, or the session is replaced, the Worker stops at the next heartbeat. Failed heartbeats retry with backoff until the 180-second session lease lapses.
- **Hosted mode & cleanup**: `seedctl worker run <profile>` enforces a single-process profile lock. `seedctl worker run --hosted <profile>` uses host protocol 2. It streams one JSON status event per line on stdout and sends diagnostics to stderr. Send `drain\n` on stdin to finish admitted work or close stdin to interrupt. Both hosted and standalone runs write `status.json` for CLI status. Child executions run in POSIX process groups or Windows kill-on-close Job Objects; failed tree cleanup retains the profile lock and retries rather than admitting new work. A 30 s shutdown watchdog forces exit after closing execution trees.
- **Cache & checkpoints**: Canonical images cache by digest (LRU past 20 GiB, pinning active tasks; training exports hard-link when on the same filesystem). Training runs bind to their claiming Worker and keep local checkpoints (`weights/last.pt`, `best.pt`, `epochs.jsonl`) until final weight upload (≤8 MiB parts, 512 MiB max). Undelivered attempt bundles stay on disk for retry or `models import`.

Use `seedctl worker probe-device` to verify a CUDA or MPS training device and `seedctl worker set-device <profile> <device>` to update a profile. A **Models & training** API key grants the `models` scope for corpus transfers, model uploads and remote training.

## Corpus transfer

For pull and push, set `SEEDBUDDY_SERVER_URL` to the workbench URL and `SEEDBUDDY_API_KEY` to a **Models & training** key. YOLO export reads the local corpus.

```bash
seedctl corpus pull --model seed-detector --tag fixtures --data-root data
seedctl corpus push --model seed-detector --tag fixtures --data-root data
seedctl corpus export-yolo --model seed-detector --tag fixtures --data-root data \
  --output output/datasets/fixtures-yolo
```

Use `--model` on every command in this group. Omit `--tag` for the whole corpus or pass a tag name for a subset. Tag lookup is case-insensitive. The manifest preserves the server’s display spelling and each sample’s assigned split. The data root uses the same bounded manifest filename and content-addressed blob paths as a workbench ZIP. Reads verify blob SHA-256 digests. See [Corpus transfer](domain.md#corpus-transfer).

## Training and model delivery

Local runs produce portable bundles containing `bundle.json`, `weights.pt` and `history.json`. Managed Workers send weight parts and a completion document containing `weights`, `inference`, `validation` and `selectedEpoch`. The server attaches the frozen recipe, snapshot and classes.

The `standard` and `fast` YOLO26s presets in `configs/yolo26/` adapt resolution to the median long edge of confirmed training frames after dish cropping. Small frames train whole. Larger frames use foreground-guided patches. Standard targets 3,200 optimizer steps over 30–80 epochs. Fast targets 800 over 12–30 epochs. Omit `batch` for a worker-selected micro-batch. The nominal batch size (`nbs`, 16 in both presets) controls gradient accumulation.

- **Device acceleration**:
  - **Apple Silicon (`mps`)**: `MPS_MEMORY_BOUNDS` caps PyTorch's Metal allocator to the recommended working set (OOM in epoch 1 halves batch size; override with `PYTORCH_MPS_*_WATERMARK_RATIO`). Training enables native `bfloat16` autocast and overlaps CPU tile preparation with Metal execution via `ThreadedPrefetchLoader`.
  - **NVIDIA (`cuda`)**: Training enables native Tensor Core AMP (`bf16` when natively supported, otherwise `fp16`), `channels_last` (NHWC) layout, and multi-worker DataLoaders (`workers ≤ min(8, cpu_count)`).
- **Frame cache**: `StoredImageDataset` stores decoded, dish-cropped, scaled frames in `<dataset>/.seedctl-frame-cache` keyed by source identity, crop window, and resolution, reading tiles via `mmap_mode="r"` under a bounded disk budget.
- **Validation & pipeline constraints**: Validation scores full frames with class-aware one-to-many NMS and skips tiles outside the dish during final evaluation. When inference uses class-agnostic NMS, a second pass calibrates best-F1 confidence under that setting. `val_interval` skips intermediate validation epochs while always validating epoch 1, interval multiples, early-stopping boundaries, and the final tail; skipped epochs never overwrite `best.pt`. Multi-GPU training is unsupported. Set `inference.area` to `image` or `dish`.

### Dish framing

For `dish` models, snapshots and manifests freeze per-image dish crop windows (expanded by coverage margin, clipped to image bounds; fallback to full frame when undetected). Exports preserve canonical AVIF bytes and crop identically in training, validation, and inference. Managed `inference.area` must match the snapshot's area.

### Resolution and tiles

Frames scale their longer edge to `imgsz` and slice into `tile × tile` windows when `tile < imgsz` (≥25% overlap). Each tile owns a non-overlapping core along overlap midlines; objects belong to the tile whose core holds their center (`max_det` applies per tile; `agnostic_nms` enables class-agnostic NMS). Tiled training supports `patches_per_image`, class-balanced `foreground_sampling`, and lossless square `rot90`. Tiled inference omits dish corners outside the dish circle and executes hardware-sized tile batches (`16` on MPS when `tile_size ≤ 1024`, or `4` when larger; `32` on CUDA when `tile_size ≤ 1024` and memory ≥ 12 GB, `16` when `tile_size ≤ 1024` with less memory, `4` when larger, or `1` when memory is unknown; `4` on CPU). `imageSize`, `tileSize`, and `agnosticNms` (when enabled) enter the artifact digest.

### CLI commands

Start with `--model` and optional `--preset standard|fast` (default `standard`), or supply a complete recipe with `--spec`. Managed runs accept repeated `--tag-id` options. Local runs accept a tag name with `--tag` and freeze the compiled recipe alongside the pulled corpus before training. Protocol v7 heartbeats report accelerator, device name, memory in bytes and precision. `seedctl training workers` shows these details for worker selection. Offline bundles declare training digests in `provenance.corpus.trainDigests`. Managed runs retain snapshot membership. Resuming a local run preserves its original corpus declaration and run ID.

```bash
# Local training & resume (input.json must match canonical spec + manifest)
seedctl training local --model seed-detector --preset fast --data-root data --device mps --output output/my-training
seedctl training local --resume --model seed-detector --preset fast --data-root data --device mps --output output/my-training

# Managed training (requires a Models & training API key with the models scope)
seedctl training workers
seedctl training start --model seed-detector --tag-id "$TAG_ID" --worker mac-studio
seedctl training list --model seed-detector
seedctl training get <run-id>
seedctl training pause|resume|cancel <run-id> --model <model-id> --attempt <n>

# Model import, external packing, and offline history
seedctl models import output/my-training/bundle --model seed-detector
seedctl models list --model seed-detector
seedctl models use --model seed-detector --version <version-id>
seedctl models pack --weights last.pt --metadata bundle-meta.json --output output/candidate
seedctl training import --model seed-detector --version <version-id> --epochs results.csv
```

The YOLO export directory directly contains `dataset.yaml`, `manifest.json`, images and labels. Packaging/import verify weights on CPU; upload reservations expire after 24 h; identical imports are idempotent. See [Agent API](agent-api.md#training-and-model-delivery) for HTTP/MCP delivery.
