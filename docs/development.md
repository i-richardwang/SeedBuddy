# Development

## Setup

Prerequisites: Python 3.11+, [uv](https://docs.astral.sh/uv/), Bun 1.4.0, Docker.

```bash
uv sync --all-extras --group dev --locked
(cd web && bun install --frozen-lockfile)
(cd desktop && bun install --frozen-lockfile)
cp .env.example .env
cp web/.env.example web/.env
```

Fill in the shared authentication block in `.env` and copy it into `web/.env` (set `BETTER_AUTH_URL=http://localhost:3000` for local dev). Start storage and the workbench:

```bash
docker compose up -d postgres rustfs
docker compose run --rm bucket
cd web && bun run dev
```

Useful `web/` commands:
- `bun run format` / `bun run format:check` — format or check source and messages.
- `bun run db:generate` — generate forward Drizzle migrations in `web/drizzle/` (applied automatically on startup; see [Database schema](architecture.md#database-schema)).
- `bun run contracts:generate` / `bun run contracts:check` — regenerate or verify Python JSON Schema contracts.

To have a dev workbench serve a Worker wheel, build it from the repo root before starting `web/`:

```bash
uv run python scripts/build_worker_package.py web/worker-package
```

This writes the `seedctl` wheel and `runtime.json` (digest, host protocol, Python version, lockfile constraints). Without it, connect Workers installed from source. See [Desktop app](desktop.md#development) for Electron dev commands.

## Deployment

### Docker Compose

```bash
cp .env.example .env
# Replace default storage credentials and fill in the auth block
docker compose up --build -d
```

Compose starts the workbench (`:3000`), maintenance (`bun dist/maintenance.js`, no public port), PostgreSQL, RustFS (`:9000` / console `:9001`), and a one-shot bucket initializer. `Dockerfile.web` builds both the web app and the `seedctl` worker package from the same source commit.

Maintenance CLI entry points (after `cd web && bun run build`):
- `bun run maintenance` — long-running loops ([Images](images.md#maintenance))
- `bun run images:analyze [batch-size]` — finite dish-analysis sweep
- `bun run blobs:collect` — single blob GC pass

### Zeabur

[`zeabur-template.yaml`](../zeabur-template.yaml) deploys the workbench, maintenance, PostgreSQL, and MinIO. Workers run externally.

## Verification

The default suite uses PGlite and in-memory blobs (no external services required). Run the full deterministic gate from the repo root:

```bash
make check
```

This runs:
- `make check-python` — Python architecture check, Ruff lint/format, Pyright, pytest.
- `make check-web` — production build, architecture/composition/contracts/Prettier checks, Biome lint, TypeScript, `bun test --preload ./test/dish-integrity.ts` (note: there is no `test` script in `package.json`, and `bunfig.toml` only preloads `./test/setup.ts`, so running web tests directly requires `cd web && bun test --preload ./test/dish-integrity.ts`).
- `make check-desktop` — desktop build, Prettier, Biome, TypeScript, tests.

The Web and PostgreSQL suites check that each placed photo agrees with its unit’s dish when the suite finishes. `make check-web` also reruns the review queue and corpus split tests in random order on a fresh in-memory database. To reproduce a failure, use the seed printed by Bun, for example `make check-web-order SEED=3`.

For `make check-postgres`, use a dedicated test database and a role with permission to create databases. Migration tests create and drop isolated databases for each upgrade path.

Additional checks:

```bash
# Build production Docker image
make check-image

# PostgreSQL concurrency, constraints and migrations (use a disposable test database)
SEEDBUDDY_TEST_DATABASE_URL=postgres://seedbuddy:seedbuddy@localhost:5432/seedbuddy make check-postgres

# S3 BlobStore contract suite
AWS_ACCESS_KEY_ID=seedbuddy AWS_SECRET_ACCESS_KEY=seedbuddy AWS_REGION=us-east-1 \
  SEEDBUDDY_TEST_S3_ENDPOINT=http://localhost:9000 SEEDBUDDY_TEST_S3_BUCKET=seedbuddy \
  make check-s3
```
