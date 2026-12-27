# Architecture

SeedBuddy has four top-level components:
- **`web/`**: Workbench UI, API server, PostgreSQL schema, Agent API, and the MCP server (TypeScript, React 19, TanStack Start, Bun).
- **`src/seedctl/`**: Python Worker runtime, corpus transfer CLI, detectors, and training runner.
- **`desktop/`**: Electron app wrapping the workbench UI and hosting a local personal Worker. Uses HTTP and the `seedctl` host protocol. Hosted workers emit status transitions as JSON lines on stdout. The generated package and protocol contracts are shared across runtimes.
- **`packages/seedbuddy/`**: Standalone Python CLI for photograph sorting and review (zero dependencies on `seedctl` or `web/`; pins its `dish-recipe.json` copy to `seedctl`'s via test).

## Web boundaries

Enforced automatically by `bun run architecture:check` (`web/scripts/check-architecture.ts`, which orchestrates `architecture.ts`, `composition.ts`, `operation-contracts.ts`, `public-exports.ts`, and `table-ownership.ts`); Vite also blocks `web/src/server/` from client bundles.

- `domain/` and `lib/` are pure TypeScript (no React, i18n, `features/`, `server/`, or browser globals; `lib/` cannot import `domain/`).
- `ui/` may use domain types, never `features/` or Server Functions.
- `features/` owns browser requests, form state, and interaction lifetimes.
- `routes/` and `functions/` are thin entry points; client components must stay SSR-safe (no browser globals during render).

See [Backend architecture](backend-architecture.md) for server rules.

## Contracts and errors

- Zod schemas in `web/src/domain/` are the single source of truth for UI forms, server validation, and generated Python JSON Schemas ([Wire contracts](backend-architecture.md#wire-contracts)).
- A write offered to both the workbench and agents has one command contract in `web/src/domain/<module>/commands.ts`: its name, scopes, destructive and idempotent flags, input and output. The Server Function validates with that input and the agent catalog projects the whole contract. Both surfaces use the same fields, including `tagIds` and `preset`. For reads, the workbench loads page view models and agents receive stable query results. [Command contracts](backend-architecture.md#command-contracts)
- Domain errors inherit `web/src/domain/errors.ts` with stable codes. Server Functions serialize expected refusals as `business_failure` for UI translation; HTTP/MCP adapters map them to protocol status codes.

## Models, corpora and experiment versions

The corpus module owns sample membership, splits, tags, archive transfer and which experiments a model draws samples from. The experiments module only refuses to delete such an experiment or change its model. It records which culture dish each unit is and each photo shows, and the corpus reads that to keep each dish on one side of a split. Training freezes confirmed samples and their assigned splits into content-addressed snapshots. Inference scheduling and version comparison use the same live validation benchmark.

Each experiment uses its pinned version when present. An active experiment without a pin follows the model default. Archiving preserves the effective version, including the absence of a version. An archived experiment without a pin therefore stays versionless when a default is later selected. Reopening preserves a pin by default. Reopening with `followDefault` clears the pin and resumes following the model default. Archiving an experiment with records also publishes its result. Archive and model changes serialize with observation creation on the experiment row.

## Evidence and pointers

Four rules govern stored evidence:

- **Facts are immutable, pointers move.** An annotation revision holds its complete document and never changes. `annotations` holds only which revision is the head for an image and model. Training snapshots point at the revisions they took. A manual count works the same way: `experiment_manual_reading_revisions` holds every count and clearing of a cell, and `experiment_manual_readings` only which one stands. The database derives that pointer from the history, and the history stays when its unit or observation is deleted.
- **Facts about an image are keyed by its content, not by its storage.** Image bytes that nothing refers to are collected. Which dish an image shows, and that somebody removed it from a model’s samples, are kept by digest and hold when the same bytes are uploaded again.
- **A derived result carries the key of its input.** A detection records the framing it read in `framing_digest`. It is fresh while that key equals the image’s current one. Changing the framing changes the key and touches no detection.
- **Freezing keeps the result with its evidence.** An active experiment follows annotation heads, fresh detections and the unclear mark. A result version stores what they came to in `experiment_result_releases` and, for each photo, the confirmed revision ID, detection document, framing, dish and unclear flag in `experiment_result_release_images`. Neither is ever changed or deleted. Archiving publishes one and points `experiments.archived_release_id` at it; reopening clears that pointer and leaves the version.

## Compute and storage

Worker setup offers platform-specific commands for macOS, Linux with CUDA, and Windows. macOS can run a launchd service. Linux and Windows use foreground profiles. Desktop probes the workbench with a timeout, enforces a package download deadline, and verifies the advertised host protocol and package digest. The tray shows personal Worker status and provides access to logs. An offline launch offers retry or a change of workbench. Desktop remembers the enrolled account, checks ownership when the workbench session changes, and asks before switching the personal Worker to another account.

Image uploads commit canonical AVIF metadata before returning. Maintenance analyzes pending images and the first preview request generates the display image. Image and weight uploads write immutable objects outside their metadata transactions. [Image storage](images.md)

## Worker sessions

A Worker process is one session. The session carries the only lease and names the one task or run it holds, so inference and training share a single slot. Heartbeats keep both alive and report revoked work back to the Worker. Tasks and runs keep their own tables, attempts, deadlines and progress. [Worker control planes](backend-architecture.md#worker-control-planes)

## Annotation lifetime

- A connected MCP agent uses a revocable OAuth grant independent of its browser session. Review lists active runs, their progress, and the last activity. A reviewer can cancel a run. Maintenance cancels idle runs after two hours. [Agent API](agent-api.md)
- A **proposal** is a submitted changeset: suggested operations on one or more images. For each image it is either a **scan**, judged as a whole, or a **patch**, judged operation by operation. A full sweep produces a scan, including when it finds zero boxes. A scoped redraw produces a patch only if it changes boxes. Each commit that changes the annotation appends one **revision** and moves the **head** to it. Rejecting a suggestion leaves the head in place.
- `ImageWorkbench` keeps one `ImageViewport` mounted across edits, saves, conflicts and modes (preserving layers, zoom, pan, and preview-to-full layering).
- The workbench is always in exactly one mode: browse, edit, compare, suggestion, dish, history or preview (`domain/annotation/workbench.ts`). A reducer stores only what the reviewer opened. A projection combines that with the server reading, the draft and the lock, and derives the toolbar, the single notice, the shortcuts, the layers and the next step. History and dish framing keep what they cover, so closing them returns there.
- An image initially opens locked when it has a canonical annotation and no pending review work. Other images open unlocked. A lock choice on an annotated image without pending suggestions persists across similar images. A lock on a pending or unannotated image applies to that view alone.
- Only the reviewer’s own edits are client state (`domain/annotation/editing.ts`). Without edits the canvas shows the served reading directly, so refreshes need no synchronization. An edited draft remembers the revision and scan it started from. A changed base revision or a change to the scan being edited raises a conflict. The draft stays on the canvas until the reviewer reloads. The server checks the observed revision on every save and the operation IDs on scan confirmation.
- Enter confirms whole-image coverage. Mod+S saves a draft or preserves the confirmation of an edited annotation. Saving a scan as a draft supersedes the scan. Whole-image confirmation submits the edited scan candidate with its observed revision and operation IDs.

## Python boundaries and execution identity

- Python layer dependencies and cycle freedom are enforced by `scripts/check_architecture.py` (the authoritative layer graph).
- The Worker reports one Ultralytics runtime fingerprint derived from its framework version and execution code.
- **Artifact digest** identifies model weights and inference configuration ([`seedctl`](seedctl.md#training-and-model-delivery)).

## Database schema

Startup applies forward migrations in `web/drizzle/` via [database bootstrap](backend-architecture.md#persistence-and-startup). Applied migrations are immutable. A step that needs the application’s own rules, such as keeping results from before one measurement per experiment, runs right after them and before anything is served. Managed and offline deliveries reference `training_records`. Managed records link to `training_snapshots` and `training_snapshot_images`. Offline records can also declare image digests in `training_record_train_images` before those images are uploaded. Retired versions retain their detection boxes and remain readable through existing experiment pins.
