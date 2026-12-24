# Agent API

Exposes workbench operations for experiments, model corpora, models, training, and inference over HTTP and MCP from a single registry (`web/src/server/agent/operations.ts`). Query `GET /api/agent/operations` for the operation list visible to your key, required scopes, flags, and JSON Schemas.

## Authentication

- **API keys**: Personal key (`vf_…`, scopes `experiments`, `models`, and `annotation`) via `Authorization: Bearer vf_…`.
- MCP OAuth 2.1 grants work on `/api/mcp` and the scoped HTTP transfers below. Browser sign-out, password changes, and browser session expiry leave the grant active. Disconnect the client in Integrations to revoke its access and refresh tokens. Each request checks the token scopes against current grants, account status, and client status.
- Account/credential state is re-checked on every request (revoking, disconnecting, suspending, or deleting takes effect immediately).

## HTTP surface

| Endpoint | Purpose |
| --- | --- |
| `GET /api/agent/operations` | List operations (`query`/`command`, `destructive`, input/output JSON Schemas) |
| `POST /api/agent/<name>` | Execute an operation with JSON input (`{"result": ...}`) |
| `POST /api/images` | Idempotently upload raw image bytes (exact `Content-Length`, ≤64 MiB) → `{"digest":"…"}` |

Error body: `{"error":{"code":"…","message":"…"}}`. Status mapping: `400` (`invalid_request`), `401` (`unauthorized`), `403` (`forbidden`), `404` (`not_found`), `409` (`conflict`), `411` (missing/invalid `Content-Length`), `413` (payload too large), `500` (`internal_error`, no details leaked).

## MCP surface

`POST /api/mcp` serves stateless Streamable HTTP MCP (`2026-07-28` and `2025-06-18`; `GET`/`DELETE` return `405 Allow: POST` after auth). The server registers experiment, model, and [annotation tools](ai-annotation.md) according to the caller’s scopes. Annotation tools are available over MCP only. Either `models` or `annotation` grants access to `find-images`, `list-models`, `list-model-samples`, and `list-model-tags`. Corpus and model mutations require `models`. Integrations provides these commands with your deployment URL.

```bash
claude mcp add --transport http seedbuddy 'https://<workbench>/api/mcp'
codex mcp add seedbuddy --url 'https://<workbench>/api/mcp'
```

- **OAuth 2.1**: Unauthenticated calls receive `401` with RFC 9728 `WWW-Authenticate` (`/.well-known/oauth-protected-resource/api/mcp`). Supports Bearer and DPoP tokens (replay-protected), public-IP/DNS-pinned Client ID Metadata Documents (no redirects), and dynamic registration.
- **Isolation**: Tokens are audience-bound to `<BETTER_AUTH_URL>/api/mcp`. `Host` and browser `Origin` must match `localhost` or `BETTER_AUTH_URL`.
- **Binary transfers**: Image bytes (`POST /api/images`) and model weights (`prepare-model-upload` → HTTP `PUT` → `register-model-upload`) always transfer over HTTP, never base64 over MCP.

Annotation tools publish output schemas and return machine-readable `structuredContent` alongside text or image panels. Use `{model, digest}` for image references. `changeset-create` returns `changesetId`. Pass that field to `changeset-append`, `changeset-read`, `changeset-submit`, or `changeset-cancel`. Only the author can cancel an open batch. See [AI annotation](ai-annotation.md) for the review workflow.

## Error and upload contracts

- Domain errors (`ValidationError`, `ConflictError`, `NotFoundError`) project to coarse transport codes (`invalid_request`, `conflict`, `not_found`, `unauthorized`, `internal_error`). MCP returns `isError: true` with the same `{"code":"…","message":"…"}` as JSON text. Input that does not fit an operation’s schema is refused by MCP in plain text.
- `conflict` (HTTP 409) means that the request was well formed and the present state does not allow it: the experiment is archived, somebody changed the same count first, a dish was trained on. It is the only code for all of these, and the message says which one it was and what would lift it. The finer codes in the source, such as `experiment_sample_source`, only pick the workbench’s translated text and are never sent to an agent.
- All raw-body uploads enforce exact `Content-Length` (`411` missing/invalid, `413` over limit, `400` truncated).
- Image, corpus transfer, agent, enrollment, and worker routes return `{"error":{"code":"…","message":"…"}}`. Worker protocol mismatch returns 426, suspended accounts 403, and work the session no longer holds 409.

## Transfer surface

Use a browser session, a scoped API key, or an MCP OAuth bearer for model manifests and canonical image transfer. These transfers require `models` for programmatic credentials. The raw image upload accepts either `experiments` or `models`. The JSON operation catalog and JSON operation calls require an API key. Upload image blobs before sending a manifest.

| Endpoint | Result |
| --- | --- |
| `GET /api/transfer/models/:model` | Returns the full corpus manifest. Add `?tagName=<name>` to select a tag by case-insensitive name within the model. An invalid tag returns 400, an unknown model or tag returns 404, and an oversized manifest returns 422. |
| `PUT /api/transfer/models/:model` | Imports a manifest whose `model.id` matches the URL. Returns 201 with `{"modelId":"…","tagId":null}` for the full corpus or the new tag UUID in `tagId` for a subset. A malformed manifest or mismatched model ID returns 400. An existing tag on this model returns 409 for a subset import. |
| `GET /api/images/:digest` | Returns canonical AVIF bytes. |
| `PUT /api/images/:digest` | Stores a canonical AVIF image after verifying its digest. |

See [Corpus transfer](domain.md#corpus-transfer) for scope names, limits and archive layout.

## Experiment lifecycle

`create-experiment` requires `model`. `update-experiment` accepts a different model while the experiment has zero observations and is not a [sample source](#model-corpus-operations) of its present model. `delete-experiment` deletes one that has no records and no release, and that is no such source either. For a source both return HTTP 409 with code `conflict`: removing it takes `set-model-sample-source` and the `models` scope. Observation operations inherit the experiment’s model and measurement; an observation takes only a date, a note and photos. `set-experiment-version-pin` takes `{experiment, versionId}`, with null following the model default on an active experiment. Experiment mutations on an archived experiment return HTTP 409 with code `conflict`. Read operations and workbook export remain available. `archive-experiment` records the archive time. If the experiment has records, it also captures the default version when available and publishes the result as a release of kind `archived`, which the experiment reads until it is reopened. `get-experiment` then answers with that release’s design, whose `model` is `{id, name, classes}` as archived. The model’s present classes and settings, which may have changed since, are in `list-models`. That release is permanent, like every other. Archiving an experiment without records creates no release, so `get-experiment` still returns the full model settings. `unarchive-experiment` accepts `{experiment, followDefault?}`. The archive’s release stays. Omitting `followDefault` or passing false retains the pin. Passing true resumes the model default on reopen. Experiment sheet cells return `unfoundClasses` and a null reading when a detection cannot cover the measured classes. `countDrop` and `image.uncertainty` flag [counts worth checking](readings.md#doubts-worth-checking) without changing them; `image.uncertainty` is null in reads of a whole experiment. Summary `unrated` entries give the unit ID, code and baseline gap.

Neither command says anything about the model’s samples. Whether an experiment’s photos join them is set with [`set-model-sample-source`](#model-corpus-operations), which takes the `models` scope.

`measurement` states what the experiment [counts and divides by](readings.md#measurement). It is optional on `create-experiment`, where omitting it applies the model’s suggested classes under `measured_day`, and required on `update-experiment`. Give one of three shapes, with no fields from another:

```json
{"baselineMode": "measured_day", "numeratorClasses": ["germinated"], "denominatorClasses": ["ungerminated", "germinated", "dead"]}
{"baselineMode": "fixed_count", "numeratorClasses": ["germinated"], "defaultInitialCount": 50}
{"baselineMode": "same_day", "numeratorClasses": ["germinated"], "denominatorClasses": ["ungerminated", "germinated", "dead"]}
```

`set-unit-baselines` chooses the baseline observation of units under `measured_day`, and `set-unit-initial-counts` the initial count of units under `fixed_count`. Each returns HTTP 409 with code `conflict` under another mode. Sheets, unit rows and summaries carry `rateKind`. When it is `visible_proportion`, do not report `rate` as a germination rate.

`enter-manual-readings` appends to each unit’s [manual count history](readings.md#manual-count-history). Sheets return the standing count’s `revisionId`. Every entry has to pass it back as `expectedRevisionId`, or null for a unit that had no count. Leaving the field out is an invalid request. If anyone changed one of those counts since, the whole request is refused with HTTP 409 and code `conflict`, and the message names each unit by code and ID. Read them again before you decide what to replace. That also holds after a lost response: a repeated request is refused if the first one went through.

`assign-images-to-observation` and the `images` of `create-observation` work the same way for photos. Each image has to say what it `replaces`: the digest of the photo the unit holds on that observation, from the sheet’s `image.digest`, or null when it holds none. For a new observation that is always null. If any unit holds something else, no image of the request is assigned and the message names those units. Uploaded photos are kept, so read the sheet again and send the same digests with the current `replaces`. A photo that has been replaced and is not used elsewhere in the request returns to the [photo inbox](interface.md#workflow-contracts) of the account making it.

[Result versions](readings.md#result-versions) are called releases here:

| Operation | Input | Result |
| --- | --- | --- |
| `create-experiment-release` | `{experiment, label, note?}` | Freezes the current result, active or archived, and returns `{id, experiment, version, kind, label, note, createdAt, createdBy, effectiveVersionId}`. `kind` is `published`, `archived` or `upgraded`. `createdBy` is the author’s name, null when nobody published it by hand. Permanent: afterwards the experiment cannot be deleted or change its model. |
| `list-experiment-releases` | `{experiment}` | The releases, newest first. |
| `get-experiment-release` | `{experiment, release, treatment?, page?, pageSize?}` | The frozen design, `measurement` and `summary`, with a page of unit rows shaped like `get-experiment`. `model` is `{id, name, classes}` as frozen, without the model’s present settings. The same request always returns the same bytes. |
| `compare-experiment-results` | `{experiment, before, after}` | [How two results differ](readings.md#comparing-results). `before` is a release ID; `after` is another, or null for what the experiment reads now. `same` is true when both export the same table, with the same class columns in the same order. `conditions`, `subjects`, `statistics`, `cells` and `evidence` hold the differences. The `kinds` of a cell say what changed, with `rate` among them whenever its rate did. Up to 200 cells are listed under each of the last two, and `totals` counts them all. |

Publishing does not wait for unfinished detections, so read the sheet for null readings first. An experiment without photos, counts or culture events returns 409.

## Model corpus operations

With the models scope, `retire-model-version` and `restore-model-version` accept a model and version ID. Retire a non-current version to stop inference and benchmarking. Restore requires retained weights. `use-model-version` selects an available version as current. Call `preview-model-version-impact` with `{model, version}` first: it returns `followingExperiments`, what the switch [would change](readings.md#previewing-a-version) in each experiment that follows the default, and `unaffectedExperimentsCount`. Read `missingClasses` even when `preview` is null, since the experiment would lose counts or rates that need them. A null `meanShift` means that no mean stands on both sides, not that nothing moves. The weights upload PUT accepts a workbench session or a `models` API key or OAuth bearer. A valid OAuth token with insufficient scope receives HTTP 403.

Use `list-model-samples`, `add-model-samples`, `remove-model-samples` and `set-sample-split` with a model ID. `set-sample-split` moves every sample of the [culture dish](domain.md#culture-dishes-and-splits) and answers with `updated`, how many moved. A dish with a photo used for training cannot move to validation: the request returns HTTP 409 with code `conflict`. A removed sample stays out of the [sample sync](domain.md#sample-sync) until it is added again, even if its photo is deleted from storage and uploaded anew. Add stored digests and filenames, select individual experiment photos, or import an observation or a whole experiment. Whole-experiment imports skip unclear photos and photos excluded by a culture event on their observation day. `find-images` accepts a filename or workbench link and optional model and tag filters. Each result identifies a model and digest and lists all experiment and corpus placements for that pair. A model image link can also resolve an unplaced stored image. A tag filter requires corpus membership with that tag for every input type.

`list-model-sample-sources` lists the model’s experiments with whether each is a source of its samples. `set-model-sample-source` takes `model`, `experiment` and `enabled`. Adding a source answers with `added`, the photos that joined at once. The experiment must belong to the model.

Use `list-model-tags`, `create-model-tag`, `rename-model-tag` and `delete-model-tag` to manage labels. `tag-model-samples` and `untag-model-samples` take a model ID, tag ID and image digests.

## Training and model delivery

`start-training-run` requires `model` and a nullable `targetWorkerId`. Supply optional `tagIds` to scope the confirmed corpus. Choose `preset` (`standard` by default, or `fast`) with optional `overrides`, or supply a complete `recipe` on its own. The service compiles the preset against the frozen snapshot. In `overrides`, omit a field to inherit the preset value. Use `tile: null` for whole-frame training or `batch: null` for a worker-selected micro-batch. Both presets use automatic batching by default. For example, `{"model":"seed-detector","targetWorkerId":null,"preset":"fast","overrides":{"epochs":15}}` queues 15 epochs on a shared worker.

Protocol v7 workers report `hardware` with `accelerator` (`cuda`, `mps` or `cpu`), `deviceName`, `memoryBytes` and `precision`. A worker reports `null` for device measurements it cannot obtain. `list-training-workers` includes the most recent report or `null` if hardware is unknown. `get-training-run` includes the recorded `preset` for managed runs, or `null` for a custom recipe or an older run with no recorded preset. `control-training-run` takes the model, run ID, expected attempt and control action.

A paused or cancelled run stops on its worker within one heartbeat, about 20 seconds. Pause and cancel check the recorded sender, when present, and allow an administrator to intervene. Training and model operations execute under the authenticated account (`list-training-workers` returns shared Workers + caller's personal Workers; targeting another user's personal Worker returns `conflict`). `import-training-record` accepts up to 300 epoch observations per batch and rejects conflicting duplicate metrics.

`list-training-runs` and `get-training-run` return a `kind` of `managed` or `offline`. Managed runs include execution state and a snapshot ID. Offline records include their declared external corpus. The detail response includes measured epochs and output versions.

A bundle declares training membership in `provenance.corpus`. The benchmark uses `trainDigests` and any `snapshotId` that matches a local snapshot of the same model. See [`seedctl`](seedctl.md#training-and-model-delivery) for recipes and local delivery.
