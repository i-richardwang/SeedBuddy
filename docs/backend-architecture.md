# Backend architecture

`web/src/server/` is a modular monolith with inward dependencies:

```text
Routes / Server Functions / HTTP & MCP adapters
                      │
                      ▼
     Agent operations & Worker control planes
                      │
                      ▼
    Domain services (experiments, corpus, models,
    annotations, annotation-runs, readings, photos,
    images, inference, training, workers, auth)
                      │
                      ▼
    Infrastructure (Postgres/Drizzle, S3 blobs)
```

## Source boundaries

Enforced by `web/scripts/architecture.ts` (`bun run architecture:check`):
- **Public entries**: Domain modules and `queries/` expose a minimal `public.ts` for cross-module callers; internal siblings import directly.
- **Queries**: Cross-module read models live in `queries/` and compose domain modules; domain modules never import `queries/`. Each model tab loads its own projection. Image search resolves model–digest pairs and reads filenames from experiment placements and corpus membership.
- **Table ownership**: Each table has one module that may insert into, update or delete from it, declared in `TABLE_OWNERS` (`web/scripts/table-ownership.ts`). `auth` owns every table in `infra/db/auth-schema.ts`. Any module may read any table. The check follows schema imports, aliases, namespaces and local constants. It inspects `sql` templates and literal SQL passed to `raw` or `execute`. A write on a database client whose table cannot be read off the source is refused, with or without a following clause. A `delete` on a Map, Set or Headers is not a write. A table without an owner fails too. A module that needs another module's rows changed calls a function of the owner with its transaction executor.
- **Stamps**: `queries/stamps.ts` digests what a page is waiting to see change. The page loader takes the stamp in its own snapshot and the browser's probe calls the same function, so a reload always catches up with the answer that caused it. The review stamp includes pending proposal IDs and conflicts. The inbox probe includes the digests of photos awaiting analysis. Replacing one pending item with another changes the result even when the count stays constant. Worker heartbeats change the ages a probe returns and leave the stamp alone. [Async states](interface.md#composition)
- **Corpus writes**. The operation locks the model row before resolving tags and locking image digests in order. Training freezes the selected scope under that same model lock. Each job stores its scope label independently of snapshot identity.
- **Time & transactions**: Write paths and expiry-sensitive reads sample DB wall clock once via `operationTime(tx)` and reuse it for ownership and expiry fences. Multi-module writes share a transaction executor and follow consistent lock ordering.

## Command contracts

`domain/commands.ts` defines the contract type. The architecture check requires that:
- An agent command spreads exactly one contract from `domain/**/commands` and restates none of its fields. The catalog adds only the description, the transaction boundary and the handler.
- A Server Function is an exported top-level `createServerFn(...)` chain. TanStack Start extracts the handler from that shape at build time and strips the validator from the client. Wrapping the chain in a factory defeats the extraction and pulls `server/` into the client bundle, which fails the build.
- Every Server Function declares `signedIn` or `administrator` from `functions/access.ts`, which runs before input validation and supplies `context.user`. Rules about one record, such as who may stop a training run, stay in the domain service.
- A Server Function that writes validates with a schema imported from `domain/`. Writes offered only in the workbench use a plain schema there. A write that takes no input may omit the validator, and its inline handler must then not touch `data`.
- Every route answers only to a browser session unless `src/start.ts` lets it through. `src/start.test.ts` lists those open routes with what each checks instead, and fails when a new route is in neither group.

## Agent control plane

`agent/operations.ts` defines protocol-neutral queries and commands. `agentOperations` is served over HTTP and MCP. `agentTools` adds the annotation tools from `agent/annotation.ts`, which only MCP serves:
- `transaction: "operation"` — `agent/execution.ts` wraps the handler in one transaction and validates output before commit.
- `transaction: "service"` — the service manages its own transactions (uploads, multi-stage flows).
- Queries never open write transactions.
- Transport adapters authenticate and pass the acting user; the operation catalog makes no authorization decisions. Unknown HTTP operations receive a concise 404. A handler may answer with `Presented(output, panels)`. The output is validated like any other and becomes `structuredContent`. MCP sends the image and description panels after the JSON text.

## Worker control planes

- **Identity & sessions**: Workers authenticate via bearer token (stored hashed; Worker ID is never read from payloads). `workers.owner_id` is `null` for shared Workers and set for personal Workers. Protocol 7 carries the session in `SeedBuddy-Worker-Session` and the attempt in `SeedBuddy-Attempt`. Each running process gets a fresh session ID in `worker_sessions`, immediately fencing prior incarnations without waiting for the lease to lapse.
- **The session is the lease**: `worker_sessions.lease_expires_at` is the only Worker lease. Every heartbeat extends it to 180 seconds (`WORKER_SESSION_LEASE_SECONDS`). That outlasts the 30-second online and 90-second stale windows, so work never moves while its Worker still looks reachable, and it rides out a server restart. Tasks and runs keep only their own clocks: `deadline_at` for an inference attempt and `last_progress_at` for a training run.
- **One slot per Worker**: `worker_sessions.slot` names the one piece of work the session holds, as `{kind: "inference", versionId, digest, attempt}` or `{kind: "training", runId, attempt}`. The `workers` module owns it (`claimSlot`, `releaseSlot`, `slotIsHeld`). An attempt is live exactly while a live session holds it in its slot. Inference and training exclude each other through the slot and never read each other's tables. A heartbeat from a new session or after lease expiry clears the slot. A claim for the same kind of work clears a slot whose task has been deleted.
- **Heartbeats carry work**: `POST /api/worker/heartbeat` accepts an optional `activeWork` and answers with `leaseExpiresAt`, `serverTime` and `activeWorkHeld`. Pausing, cancelling or reclaiming work empties the slot. The Worker stops that work when the next heartbeat reports the loss. A heartbeat locks its session row before it samples the clock, so time spent waiting for the lock counts against the lease and two heartbeats never shorten it.
- **Lock order**: `worker_sessions` → `inference_tasks` or `training_jobs` → detection, model and outcome storage. A transaction locks at most one session. Pause, cancel, failure and publication read the holder first, lock its session, then lock the run and refuse if the attempt changed in between. Each expiry runs in its own transaction and rechecks under both locks. Phase updates and epoch reports lock only the run. `test/worker-slot-contention.test.ts` checks this order against PostgreSQL.
- **Version lifecycle**. Activation and retirement serialize on the model row. A new experiment pin checks version availability under the same model lock. Demand, claims and validation select versions with an artifact and a null retirement timestamp. Existing pins retain access to fresh stored outcomes.
- **Inference**: Separates durable tasks (`inference_tasks`), attempts (`inference_attempts`), and results (`inference_outcomes`, including zero-box outcomes). Each image and version has at most one result. A result for a different, current framing can replace it.
  - **Framing keys**: `framingDigest` names the part of an image a detection reads: `full`, or the SHA-256 of the canonical dish coverage. `images.dish_framing_digest` stores the key beside the override or analysis it comes from. `expectedFraming` returns the key a version should read now, or null while a dish awaits a current-recipe analysis. An outcome is fresh when its key equals the expected one, and every reader and scheduler uses that one predicate. The key covers the coverage margin, so changing `coverageMargin` needs a migration that recomputes stored keys. Migration 0025 assigns `legacy` to historical dish attempts and dish detections, since earlier schemas did not record which framing a dish detection read. This key never matches a live framing. Archived experiments retain the detection document visible at migration.
  - **Demand**: Demand excludes archived experiments and queues each target that has a framing and no fresh outcome. A succeeded task restarts when its outcome goes stale. A failed or waiting task restarts when its last attempt read an older framing, and a failure under the current framing stays until someone retries it. Restarting keeps the attempt number, so older attempts stay fenced.
  - **Demand scans**: Finding demand reads every active experiment and corpus, so an idle Worker’s claim does not repeat it. A claim expires lapsed attempts and takes queued work first. Only when the queue has nothing for it does it scan, and only if this process committed a change that can add demand since its last scan or that scan is 30 seconds old (`INFERENCE_DEMAND_MAX_AGE_SECONDS`). Services that can add demand call `inferenceDemandChanged(db)`, which takes effect when their transaction commits. The mark is a process-local shortcut: another process’s changes are found by the maintenance pass, which scans every 10 seconds, or by the 30-second limit.
  - **Claims & completion**: A claim fixes the coverage and its key on the attempt. The worker receives that coverage, and the result is stored under that key. If the framing changed meanwhile, the attempt succeeds, its result is dropped and the task returns to the queue. Framing edits write only the image row and never wait for a worker.
  - **Reclamation & idempotency**: An attempt expires when its deadline passes, its session lapses or another session replaces it. Expiry commits before a claim allocates the slot. Identical result re-submissions replay the receipt; terminal failures are never fabricated as zero-box detections.
- **Training**:
  - **Target auth**: Shared Workers accept runs from any user; personal Workers only from their owner (`takesTrainingFrom`, enforced at both submission and claim so runs never follow a reused Worker name across owners). Unpinned runs claim only on shared Workers. The sender or an administrator may pause or cancel a run attributed to a sender.
  - **Fencing**: Phase updates, epoch reports, failure reports and artifact publication check Worker, session and attempt, and that the session's slot still holds the run. A Worker reclaims its own run as a new attempt once its session has lapsed or been replaced.
  - **Snapshots**: Dish-area training runs settle pending dish analysis on confirmed samples before opening the transaction. The snapshot digest covers the model, classes, area, image digests, splits, coverage and confirmed annotation documents. Each new member references its immutable revision. A historical member with no matching revision at snapshot time retains its embedded document. Exactly one source is required. Managed publication checks the Worker’s `inference.area` against the frozen area.

## Annotation commits and locking

- **Annotation runs**: Dish-area runs settle pending dish analysis on demand before opening the transaction. Starting a run takes the image advisory lock to freeze inputs and tasks (`annotation_runs_active_idx` allows ≤1 active run per `(image, model)`). Each claim prefers a region no agent was sent to in the last five minutes, then the one sent out longest ago. Those dispatch hints live in process memory and grant nothing. PostgreSQL serializes acceptance of each preview, including retries. Completion, cancellation and expiry after two idle hours clear stored previews. A completed run links to its changeset when it produces a proposal. PNG rendering runs outside DB transactions.
- **Combined layers (`readings/`)**: `imageReadings` and `imageDetection` read the annotation head and the fresh detection. They join DB-generated `tally` columns (`document_tally`) so counts are read without parsing full annotation documents.
- **One commit path (`annotations/commit.ts`)**. Every save, decision, import, restore, submission and revert goes through `commitImageAnnotation`. It takes the image lock, reads the head and the pending proposals, checks the observed revision, asks `decideImageAnnotation` in `domain/annotation/decide.ts` what changes, and writes the result. The decision is pure and covers the new revision, the settled scans and operations, and the conflicts of whatever stays pending. Callers never refresh conflicts or settle scans themselves.
- **Revisions**. A commit appends at most one immutable revision with its full document, then moves the head pointer. The `annotation_heads` view joins the two for readers. Applied operations link to that revision and store their individual effective box deltas in chunked updates. Snapshot creation likewise inserts image membership in chunks. Restores verify the observed head and copy an earlier revision’s document into a new one. Reverting a proposal locks the proposal, then images in ascending digest order.
- **Proposals**. Each submitted changeset is a proposal. Each member image has a `kind`. A `scan` carries a `scan_status` of `pending`, `confirmed`, `rejected`, `superseded`, or `reverted`; a `patch` carries none. As-is confirmation records `confirmed_revision_id`, which must still be the head for a revert to restore the prior image. Canvas-edited confirmation records the final boxes in each surviving operation’s effective delta and rejects deleted suggestions as superseded. The revision belongs to the reviewer and the scan has no whole-image revert receipt.
- **`conflict` and `resolution_reason`**. `conflict` says why a pending operation cannot apply now. Every commit derives it again, and a settled operation has none. `resolution_reason` says why a settled operation ended as it did (`superseded`) or why its revert was refused (`later-edit`), and is never recomputed. Check constraints enforce both, along with the receipt each status requires. The agent contract exposes either value through `conflict`.
- **Photo inbox (`photos/`)** stores one row per owner and digest. Placement releases the acting user’s entry in the same transaction. Other owners’ entries for the same digest remain available.

## Wire contracts

`web/src/domain/` Zod schemas are authoritative. `bun run contracts:generate` emits JSON Schemas and `worker-protocol.json` into `src/seedctl/contracts/`; `bun run contracts:check` fails on drift. Python validates incoming payloads once at the boundary and outgoing payloads via `outbound`. Permanent Worker refusals (`401`, `403`, `426`) stop the Worker process rather than retrying.

## Persistence and startup

- **Bootstrap**: Entry points call synchronous `bootstrap()` to register lazy `prepareDatabase` (migrations + built-in model seeding) on first DB use. Importing domain/server/schema modules never opens a connection. PostgreSQL migrations run on a dedicated single connection under a session-level advisory lock, serializing concurrent process startups.
- **Blob immutability & GC**: Blobs are immutable by digest; Postgres is authoritative for references. Uploads write the bytes before the transaction that refers to them. That transaction takes the per-key lock it shares with GC and checks that the object is still there. If GC swept it in between, the transaction rolls back and the upload starts over, up to three times (`infra/blobs/rooted.ts`). Image uploads and trained weights both use this. GC filters live images in batches, observes an orphan grace period, and rechecks absent roots under a per-digest lock. The first preview request encodes the preview. The web server schedules dish analysis after uploads and framing resets. A separate maintenance process periodically scans for pending work and eligible retries. Model weights are validated and written before locking the reservation to record the artifact digest. A new reservation gets its own immutable weights key. Repeating preparation renews that key. After reservation expiry, collection also reclaims late writes that have neither a reservation nor a published version. Trained weights are written under `model-weights/<digest>` before the publication transaction. Collection covers that prefix too, after the orphan grace period and a recheck under a per-key lock. Training artifact parts sweep under their respective locks. All collectors run outside request and upload transactions.

## Security boundary

Four isolated principal types authenticate at the transport adapter layer:
1. **Browser sessions** (Better Auth) — UI, personal Worker ownership lookup, and enrollment. The enrollment POST requires JSON and rejects a mismatched expected owner with HTTP 412.
2. **Personal API keys** (`vf_…`) — scoped (`Experiment records`, `Image annotation`, `Models & training`).
3. **MCP OAuth 2.1 tokens** (Bearer/DPoP) — bound to the `/api/mcp` audience. Each request checks the account, client, active consent, and the intersection of token scopes with consent or active refresh grants. Browser sessions have an independent lifetime. Scoped image and model transfers use the same verifier. Disconnecting the client removes consent and revokes refresh grants.
4. **Worker tokens** — checked after verifying `SeedBuddy-Worker-Protocol` (`426` on mismatch, `401` unknown, `403` suspended owner).

The login page, public authentication and discovery routes, `/healthz`, `/worker-package.json` and `/worker-package/<file>` are accessible without a session. Each API that bypasses the browser session gate checks its own credentials.
