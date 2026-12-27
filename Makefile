.PHONY: check check-python check-web check-web-order check-desktop check-image check-postgres check-s3

check: check-python check-web check-desktop

check-python:
	uv run python scripts/check_architecture.py
	uv run ruff check src tests scripts packages
	uv run ruff format --check src tests scripts packages
	uv run pyright
	uv run pytest

WEB_TEST = bun test --preload ./test/dish-integrity.ts

# The build comes first: it generates the route tree and the compiled messages
# that the type check and the tests import.
check-web:
	cd web && bun run build
	cd web && bun run architecture:check
	cd web && bun run contracts:check
	cd web && bun run format:check
	cd web && bun run lint
	cd web && bunx tsc --noEmit
	cd web && $(WEB_TEST)
	$(MAKE) check-web-order

# Run both suites against a fresh shared database in a reproducible shuffled order.
check-web-order:
	cd web && env -u SEEDBUDDY_TEST_DATABASE_URL $(WEB_TEST) --randomize $(if $(SEED),--seed=$(SEED)) \
		src/server/queries/review-queue.test.ts src/server/corpus/splits.test.ts

check-desktop:
	cd desktop && bun run build
	cd desktop && bun run format:check
	cd desktop && bun run lint
	cd desktop && bunx tsc --noEmit
	cd desktop && bun test

check-image:
	docker build --file Dockerfile.web --tag seedbuddy-web:check .

check-postgres:
	@test -n "$(SEEDBUDDY_TEST_DATABASE_URL)" || (echo "Set SEEDBUDDY_TEST_DATABASE_URL" >&2; exit 2)
	cd web && $(WEB_TEST) src/server/corpus/samples.test.ts src/server/annotations/changesets.test.ts src/server/infra/db/schema.test.ts src/server/models/registry.test.ts src/server/images/analysis-maintenance.test.ts src/server/images/store.test.ts src/server/photos/inbox.test.ts test/domain-convergence-migration.test.ts test/immutable-evidence-migration.test.ts test/annotation-proposal-invariants-migration.test.ts test/worker-session-leases-migration.test.ts test/experiment-measurement-protocol-migration.test.ts test/evidence-history-and-releases-migration.test.ts test/legacy-results-upgrade.test.ts test/manual-draft-conflict.test.ts test/experiment-sample-sync-migration.test.ts test/training-record-train-images-migration.test.ts src/server/corpus/subscriptions.test.ts src/server/corpus/splits.test.ts test/sample-source-permissions.test.ts test/dish-partition-contention.test.ts src/server/transport/http/agent.test.ts src/server/queries/version-comparison-detail.test.ts src/server/queries/treatment-evidence.test.ts src/server/experiments/manual-readings.test.ts src/server/experiments/observation-images.test.ts src/server/experiments/bulk-writes.test.ts src/server/images/collection.test.ts src/server/experiments/releases.test.ts test/migration-concurrency.test.ts test/worker-slot-contention.test.ts src/server/workers/sessions.test.ts src/server/inference/attempts.test.ts src/server/training/runs.test.ts src/server/training/snapshots.test.ts src/server/training/publication.test.ts

check-s3:
	@test -n "$(SEEDBUDDY_TEST_S3_ENDPOINT)" || (echo "Set SEEDBUDDY_TEST_S3_ENDPOINT" >&2; exit 2)
	@test -n "$(SEEDBUDDY_TEST_S3_BUCKET)" || (echo "Set SEEDBUDDY_TEST_S3_BUCKET" >&2; exit 2)
	cd web && SEEDBUDDY_REQUIRE_S3_CONTRACT=1 bun test src/server/infra/blobs/store.test.ts
