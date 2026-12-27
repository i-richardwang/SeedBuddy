from __future__ import annotations

import json
import math
import threading
import time
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from conftest import (
    PARAMETERS,
    annotation_document,
    encoded_image,
    heartbeat_receipt,
    model_bundle,
    write_blob,
)

from seedctl.contracts.validation import validate_wire_contract
from seedctl.detectors.contract import RuntimeDescriptor
from seedctl.detectors.ultralytics import (
    DetectionLosses,
    EpochReport,
    YoloTrainingInterruptedError,
)
from seedctl.detectors.ultralytics.hardware import WorkerHardware
from seedctl.io.image_io import CANONICAL_EXTENSION
from seedctl.training.documents import TrainingClaim, TrainingSnapshot
from seedctl.worker import session as worker_session
from seedctl.worker import training as training_worker
from seedctl.worker.connection import WorkerConnection
from seedctl.worker.images import ImageCache
from seedctl.worker.session import (
    LeaseLostError,
    WorkerClient,
    WorkerSession,
)
from seedctl.worker.training import (
    TrainingClient,
    materialize_snapshot,
)


def completion(weights, recipe) -> dict[str, Any]:
    bundle = model_bundle(weights, recipe)
    return {key: bundle[key] for key in ("weights", "validation", "inference")} | {
        "selectedEpoch": None
    }


def _parameters(**overrides: object) -> dict[str, object]:
    return {**PARAMETERS, **overrides}


def _run(
    run_id: str = "train-one", *, parameters: dict[str, object] | None = None
) -> dict[str, object]:
    return {
        "kind": "managed",
        "id": run_id,
        "modelId": "set",
        "snapshotId": "snapshot-one",
        "createdAt": "2026-08-27T00:00:00.000Z",
        "attempt": 1,
        "targetWorkerId": None,
        "lastProgressAt": None,
        "checkpoint": None,
        "recipe": {
            "baseModel": {"reference": "yolo26n.pt", "digest": "a" * 64},
            "parameters": parameters or PARAMETERS,
            "runtime": {"framework": "ultralytics", "version": "8.4.131"},
        },
        "state": {
            "status": "running",
            "workerId": "trainer",
            "sessionId": "trainer-session",
            "phase": "preparing",
            "progress": 0.0,
        },
    }


def _snapshot(images: list[dict[str, object]]) -> dict[str, object]:
    return {
        "id": "snapshot-one",
        "modelId": "set",
        "classes": ["ungerminated", "germinated"],
        "area": "image",
        "createdAt": "2026-08-27T00:00:00.000Z",
        "images": images,
    }


def _snapshot_image(
    digest: str, split: str, boxes: list[dict[str, float]]
) -> dict[str, object]:
    return {
        "digest": digest,
        "width": 100,
        "height": 80,
        "split": split,
        "coverage": None,
        "annotation": annotation_document(digest, boxes),
    }


SESSION = WorkerSession(
    "trainer-session",
    "2026-08-27T00:00:00.000Z",
    RuntimeDescriptor("a" * 64),
    WorkerHardware("cpu", "Test CPU", 8 * 1024**3, "fp32"),
)


# Holds its work for the whole test without a workbench.
QUIET_WORKER = SimpleNamespace(
    heartbeat=lambda *_args, **_options: None, beat_at=-math.inf, lease_until=math.inf
)


def test_training_client_uses_its_own_control_plane_contract(tmp_path: Path) -> None:
    requests: list[httpx.Request] = []
    images = {}
    for variant in range(2):
        pixels = encoded_image(variant=variant)
        images[write_blob(tmp_path / "unused", pixels)] = pixels
    train_digest, val_digest = images
    snapshot = _snapshot(
        [
            _snapshot_image(
                train_digest, "train", [{"x": 10, "y": 20, "width": 8, "height": 6}]
            ),
            _snapshot_image(val_digest, "val", []),
        ]
    )
    run = _run()

    def server(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.headers["authorization"] == "Bearer training-secret"
        if request.url.path == "/api/worker/heartbeat":
            return httpx.Response(200, json=heartbeat_receipt())
        if request.url.path == "/api/worker/training/claim":
            return httpx.Response(200, json={"run": run})
        if request.url.path == "/api/worker/training/runs/train-one/snapshot":
            return httpx.Response(200, json=snapshot)
        digest = request.url.path.removeprefix(
            "/api/worker/training/runs/train-one/images/"
        )
        if digest in images:
            return httpx.Response(200, content=images[digest])
        return httpx.Response(404)

    client = TrainingClient(
        WorkerClient(
            WorkerConnection(
                server_url="https://example.test", token="training-secret"
            ),
            SESSION,
            transport=httpx.MockTransport(server),
        )
    )
    try:
        client.worker.heartbeat()
        claim = client.claim()
        assert claim is not None
        dataset_yaml = materialize_snapshot(
            client,
            claim,
            tmp_path / "dataset",
            images=ImageCache(tmp_path / "images"),
            cancelled=lambda: False,
        )
    finally:
        client.worker.close()

    assert requests[0].headers["SeedBuddy-Worker-Session"] == "trainer-session"
    paths = [request.url.path for request in requests]
    assert paths[:3] == [
        "/api/worker/heartbeat",
        "/api/worker/training/claim",
        "/api/worker/training/runs/train-one/snapshot",
    ]
    assert sorted(paths[3:]) == sorted(
        f"/api/worker/training/runs/train-one/images/{digest}"
        for digest in (train_digest, val_digest)
    )
    train_image = next((tmp_path / "dataset/images/train").iterdir())
    train_label = next((tmp_path / "dataset/labels/train").iterdir())
    val_label = next((tmp_path / "dataset/labels/val").iterdir())
    assert train_image.name == f"{train_digest}{CANONICAL_EXTENSION}"
    assert train_label.name == f"{train_digest}.txt"
    assert val_label.name == f"{val_digest}.txt"
    assert train_image.read_bytes() == images[train_digest]
    assert train_label.read_text().strip() == (
        "0 0.14000000 0.28750000 0.08000000 0.07500000"
    )
    assert val_label.read_text() == ""
    assert dataset_yaml.read_text() == (
        "train: images/train\nval: images/val\nnames:\n  0: ungerminated\n  1: germinated\n"
    )


def test_a_run_fetches_only_the_images_this_machine_does_not_hold(
    tmp_path: Path,
) -> None:
    images = {}
    for variant in range(3):
        pixels = encoded_image(variant=variant)
        images[write_blob(tmp_path / "unused", pixels)] = pixels
    held, torn, missing = images
    snapshot = TrainingSnapshot.from_document(
        _snapshot(
            [
                _snapshot_image(held, "train", []),
                _snapshot_image(torn, "train", []),
                _snapshot_image(missing, "val", []),
            ]
        )
    )
    cache_root = tmp_path / "images"
    earlier = ImageCache(cache_root)
    with earlier.holding([held], images.__getitem__) as pending:
        pending[held].result()
    earlier.close()
    (cache_root / ".partial").mkdir(exist_ok=True)
    (cache_root / ".partial" / f"{torn}.cut").write_bytes(images[torn][:10])
    requested: list[str] = []

    class Client:
        def fetch_snapshot(self, _claim: TrainingClaim):
            requested.append("snapshot")
            return snapshot

        def download_image(
            self, _claim: TrainingClaim, digest: str, **_options
        ) -> bytes:
            requested.append(digest)
            return images[digest]

    cache = ImageCache(cache_root)
    claim = TrainingClaim.from_document(_run())
    dataset = materialize_snapshot(
        Client(),  # type: ignore[arg-type]
        claim,
        tmp_path / "one",
        images=cache,
        cancelled=lambda: False,
    )
    first = list(requested)
    again = materialize_snapshot(
        Client(),  # type: ignore[arg-type]
        claim,
        tmp_path / "one",
        images=cache,
        cancelled=lambda: False,
    )
    materialize_snapshot(
        Client(),  # type: ignore[arg-type]
        claim,
        tmp_path / "two",
        images=cache,
        cancelled=lambda: False,
    )
    cache.close()

    assert first[0] == "snapshot"
    assert sorted(first[1:]) == sorted([torn, missing])
    assert again == dataset
    assert requested == [*first, "snapshot"]
    linked = tmp_path / f"one/images/train/{torn}{CANONICAL_EXTENSION}"
    assert linked.read_bytes() == images[torn]
    assert linked.stat().st_ino == cache.path(torn).stat().st_ino


def test_snapshot_parser_validates_every_image_entry() -> None:
    snapshot = TrainingSnapshot.from_document(
        _snapshot(
            [
                _snapshot_image("1" * 64, "val", []),
                _snapshot_image("2" * 64, "train", []),
            ]
        )
    )
    assert snapshot.images[0].split == "val"
    assert snapshot.images[0].annotation.digest == "1" * 64

    valid_images = [
        _snapshot_image("1" * 64, "val", []),
        _snapshot_image("2" * 64, "train", []),
    ]
    with pytest.raises(ValueError, match=r"snapshot.*shared contract"):
        TrainingSnapshot.from_document({**_snapshot(valid_images), "schemaVersion": 99})
    with pytest.raises(
        ValueError, match=r"snapshot.images\[0\].split.*shared contract"
    ):
        TrainingSnapshot.from_document(
            _snapshot(
                [
                    _snapshot_image("1" * 64, "test", []),
                    _snapshot_image("2" * 64, "train", []),
                ]
            )
        )
    with pytest.raises(ValueError, match=r"images\[0\].annotation describes another"):
        TrainingSnapshot.from_document(
            _snapshot(
                [
                    {**_snapshot_image("1" * 64, "val", []), "digest": "2" * 64},
                    _snapshot_image("3" * 64, "train", []),
                ]
            )
        )


def test_training_client_returns_image_bytes_for_cache_verification() -> None:
    client = TrainingClient(
        WorkerClient(
            WorkerConnection(server_url="https://example.test", token="secret"),
            SESSION,
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, content=b"bad")
            ),
        )
    )
    try:
        assert (
            client.download_image(TrainingClaim.from_document(_run()), "a" * 64)
            == b"bad"
        )
    finally:
        client.worker.close()


def test_training_client_surfaces_lease_loss() -> None:
    client = TrainingClient(
        WorkerClient(
            WorkerConnection(server_url="https://example.test", token="secret"),
            SESSION,
            transport=httpx.MockTransport(
                lambda _: httpx.Response(409, text="lease expired")
            ),
        )
    )
    try:
        with pytest.raises(LeaseLostError, match="lease expired"):
            client.enter_phase(TrainingClaim.from_document(_run()), "preparing")
    finally:
        client.worker.close()


def test_claim_response_requires_a_run_object() -> None:
    client = TrainingClient(
        WorkerClient(
            WorkerConnection(server_url="https://example.test", token="secret"),
            SESSION,
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, content=json.dumps({"run": []}))
            ),
        )
    )
    try:
        with pytest.raises(ValueError, match="training run.*shared contract"):
            client.claim()
    finally:
        client.worker.close()


def test_training_claim_parses_the_complete_claim_contract() -> None:
    fixture = Path(__file__).parent / "fixtures" / "contracts" / "training-claim.json"
    response = json.loads(fixture.read_text(encoding="utf-8"))
    claim = TrainingClaim.from_document(response["run"])

    assert claim.run_id == "train-one"
    assert claim.snapshot_id == "snapshot-one"
    assert claim.worker_id == "trainer"
    assert claim.session_id == "trainer-session"


def test_training_claim_rejects_partial_or_foreign_claim_state() -> None:
    with pytest.raises(ValueError, match="training run.*shared contract"):
        TrainingClaim.from_document({"schemaVersion": 1, "id": "train-one"})
    malformed = _run()
    malformed["state"] = {"status": "running"}
    with pytest.raises(ValueError, match="training run.state.*shared contract"):
        TrainingClaim.from_document(malformed)


def test_snapshot_materialization_honors_shutdown_before_network_access(
    tmp_path: Path,
) -> None:
    class UnexpectedClient:
        def fetch_snapshot(self, _claim: TrainingClaim) -> None:
            pytest.fail("cancelled materialization must not request a snapshot")

    with pytest.raises(YoloTrainingInterruptedError, match="interrupted"):
        materialize_snapshot(
            UnexpectedClient(),  # type: ignore[arg-type]
            TrainingClaim.from_document(_run()),
            tmp_path / "dataset",
            images=ImageCache(tmp_path / "images"),
            cancelled=lambda: True,
        )


def test_a_run_paused_on_the_workbench_stops_at_the_next_heartbeat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, processes
) -> None:
    monkeypatch.setattr(worker_session, "HEARTBEAT_SECONDS", 0.001)
    paused = threading.Event()
    paths: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        if request.url.path == "/api/worker/heartbeat":
            work = json.loads(request.content).get("activeWork")
            if work is None:
                return httpx.Response(200, json=heartbeat_receipt())
            assert work == {"kind": "training", "runId": "train-one", "attempt": 1}
            return httpx.Response(200, json=heartbeat_receipt(not paused.is_set()))
        return httpx.Response(200, json={})

    def train(*_args, cancelled, **_options):
        paused.set()
        give_up = time.monotonic() + 5
        while not cancelled():
            assert time.monotonic() < give_up
            time.sleep(0.001)
        raise YoloTrainingInterruptedError("training interrupted")

    monkeypatch.setattr(
        training_worker,
        "materialize_snapshot",
        lambda *_args, **_options: tmp_path / "dataset.yaml",
    )
    monkeypatch.setattr(training_worker, "run_training_process", train)
    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    try:
        worker.heartbeat()
        with pytest.raises(LeaseLostError, match="stopped or reassigned"):
            training_worker.serve_training_claim(
                TrainingClient(worker),
                TrainingClaim.from_document(_run()),
                tmp_path,
                "cpu",
                ImageCache(tmp_path / "images"),
                stopped=threading.Event(),
                processes=processes,
            )
    finally:
        worker.close()
    assert not any(path.endswith("/fail") for path in paths)


@pytest.mark.parametrize("delivery_fails", [False, True])
def test_training_claim_reports_each_epoch_and_publishes_the_artifact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, delivery_fails: bool, processes
) -> None:
    posted: list[tuple[str, dict[str, object]]] = []
    artifacts: list[tuple[str, bytes, dict[str, Any]]] = []

    class Client:
        worker = QUIET_WORKER

        def enter_phase(self, claim: TrainingClaim, phase: str) -> None:
            posted.append((claim.run_id, {"phase": phase}))

        def report_epoch(self, claim: TrainingClaim, report: EpochReport) -> None:
            posted.append((claim.run_id, report.to_dict()))

        def publish_artifact(self, claim: TrainingClaim, bundle: Path) -> None:
            if delivery_fails:
                raise RuntimeError("delivery unavailable")
            artifacts.append(
                (
                    claim.run_id,
                    (bundle / "weights.pt").read_bytes(),
                    json.loads((bundle / "completion.json").read_text()),
                )
            )

        def report_failure(self, claim: TrainingClaim, error: str) -> None:
            if not delivery_fails:
                pytest.fail(f"unexpected failure report: {error}")

    def materialize(_client, _claim, output: Path, **_options) -> Path:
        output.mkdir(parents=True)
        dataset = output / "dataset.yaml"
        dataset.write_text("train: images/train\nval: images/val\n")
        (output / "manifest.json").write_text(
            json.dumps(
                {
                    "class_names": ["ungerminated", "germinated"],
                    "area": "image",
                    "images": [
                        {"split": "train", "digest": "a" * 64},
                        {"split": "val", "digest": "b" * 64},
                    ],
                }
            )
        )
        return dataset

    def train(
        dataset,
        output_dir,
        *,
        parameters,
        on_training_start,
        on_epoch,
        on_validation_start,
        **options,
    ):
        assert parameters == _parameters(epochs=2)
        assert options["model"] == "yolo26n.pt"
        assert options["model_digest"] == "a" * 64
        assert options["runtime_version"] == "8.4.131"
        assert options["device"] == "mps"
        output = Path(output_dir)
        (output / "weights").mkdir(parents=True)
        (output / "weights" / "best.pt").write_bytes(b"weights")
        context = {
            "codeRevision": "sha256:" + "a" * 64,
            "effectiveParameters": parameters,
        }

        summary = output / "inference.json"
        summary.write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "inference": {
                        "ready": True,
                        "confidence": 0.3,
                        "imageSize": 768,
                        "maxDetections": 500,
                        "endToEnd": False,
                    },
                    "validation": {
                        "precision": 0.5,
                        "recall": 0.4,
                        "map50": 0.45,
                        "map50To95": 0.2,
                        "fitness": 0.225,
                    },
                    "training": _run(parameters=parameters)["recipe"],
                }
            )
        )
        on_training_start()
        for epoch in (1, 2):
            on_epoch(
                EpochReport(
                    epoch=epoch,
                    train=DetectionLosses(1.0, 2.0, 0.5),
                    val=DetectionLosses(1.1, 2.1, 0.6),
                    precision=0.5,
                    recall=0.4,
                    map50=0.45,
                    map50_to_95=0.2,
                    fitness=0.225,
                    learning_rate=0.001,
                )
            )
        on_validation_start()
        return SimpleNamespace(
            best_weights=output / "weights" / "best.pt",
            summary=summary,
            context=context,
        )

    monkeypatch.setattr(training_worker, "materialize_snapshot", materialize)
    monkeypatch.setattr(training_worker, "run_training_process", train)
    claim = TrainingClaim.from_document(_run(parameters=_parameters(epochs=2)))

    with (
        pytest.raises(RuntimeError, match="delivery unavailable")
        if delivery_fails
        else nullcontext()
    ):
        training_worker.serve_training_claim(
            Client(),  # type: ignore[arg-type]
            claim,
            tmp_path,
            "mps",
            ImageCache(tmp_path / "images"),
            stopped=threading.Event(),
            processes=processes,
        )
    if delivery_fails:
        retained = tmp_path / "training-runs" / "train-one-1" / "artifact"
        assert (retained / "weights.pt").read_bytes() == b"weights"
        return

    assert [entry["phase"] for _, entry in posted if "phase" in entry] == [
        "preparing",
        "training",
        "validating",
    ]
    assert [entry["epoch"] for _, entry in posted if "epoch" in entry] == [1, 2]
    assert len(artifacts) == 1
    assert artifacts[0][:2] == ("train-one", b"weights")
    validate_wire_contract(
        "training-artifact-completion", artifacts[0][2], "published completion"
    )
    assert not (tmp_path / "training-runs" / "train-one-1").exists()


def test_interrupted_training_claim_cleans_its_attempt_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, processes
) -> None:
    outputs: list[Path] = []

    class Client:
        worker = QUIET_WORKER

        def enter_phase(self, _claim: TrainingClaim, _phase: str) -> None:
            return None

        def report_failure(self, claim: TrainingClaim, error: str) -> None:
            pytest.fail(f"an interruption is not a failure: {error}")

    def materialize(_client, _claim, output: Path, **_options) -> Path:
        output.mkdir(parents=True, exist_ok=True)
        return output / "dataset.yaml"

    def interrupted(_dataset, output_dir, **_options):
        outputs.append(Path(output_dir))
        Path(output_dir).mkdir(parents=True, exist_ok=True)
        raise YoloTrainingInterruptedError("training interrupted")

    monkeypatch.setattr(training_worker, "materialize_snapshot", materialize)
    monkeypatch.setattr(training_worker, "run_training_process", interrupted)
    claim = TrainingClaim.from_document(_run())

    for _ in range(2):
        with pytest.raises(YoloTrainingInterruptedError):
            training_worker.serve_training_claim(
                Client(),  # type: ignore[arg-type]
                claim,
                tmp_path,
                "mps",
                ImageCache(tmp_path / "images"),
                stopped=threading.Event(),
                processes=processes,
            )

    assert outputs[0] == outputs[1] == tmp_path / "training-runs/train-one-1/run"
    assert not outputs[0].exists()


def test_training_claim_reports_an_unexpected_adapter_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, processes
) -> None:
    failures: list[tuple[str, str]] = []

    class Client:
        worker = QUIET_WORKER

        def enter_phase(self, _claim: TrainingClaim, _phase: str) -> None:
            return None

        def report_failure(self, claim: TrainingClaim, error: str) -> None:
            failures.append((claim.run_id, error))

    def broken_materialization(*_args, **_kwargs) -> Path:
        raise KeyError("unexpected Ultralytics field")

    monkeypatch.setattr(training_worker, "materialize_snapshot", broken_materialization)
    claim = TrainingClaim.from_document(_run("train-broken"))

    with pytest.raises(KeyError, match="unexpected Ultralytics field"):
        training_worker.serve_training_claim(
            Client(),  # type: ignore[arg-type]
            claim,
            tmp_path,
            "mps",
            ImageCache(tmp_path / "images"),
            stopped=threading.Event(),
            processes=processes,
        )

    assert failures == [("train-broken", "'unexpected Ultralytics field'")]
    assert not (tmp_path / "training-runs" / "train-broken-1").exists()


def test_training_requests_keep_the_identity_of_their_claim() -> None:
    from dataclasses import replace

    attempts: list[int] = []

    def respond(request: httpx.Request) -> httpx.Response:
        attempts.append(int(request.headers["SeedBuddy-Attempt"]))
        return httpx.Response(200, json={})

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    client = TrainingClient(worker)
    first = TrainingClaim.from_document(_run())
    try:
        client.enter_phase(replace(first, attempt=2), "preparing")
        client.enter_phase(first, "preparing")
        assert attempts == [2, 1]
    finally:
        worker.close()


def test_local_checkpoint_resume_validates_identity_and_requires_original_worker(
    tmp_path,
):
    from dataclasses import replace

    from seedctl.training.documents import TrainingCheckpoint
    from seedctl.worker.local_training import prepare_local_training

    claim = TrainingClaim.from_document(_run())
    root = tmp_path / "train-one-1"
    root.mkdir()
    prepare_local_training(claim, root)
    for name in ("weights/last.pt", "weights/best.pt", "epochs.jsonl"):
        path = root / "run" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('{"epoch": 1}\n' if name.endswith("jsonl") else "weights")
    resumed = replace(
        claim,
        attempt=2,
        checkpoint=TrainingCheckpoint(attempt=1, epoch=1, worker_id=claim.worker_id),
    )
    destination = tmp_path / "train-one-2"
    destination.mkdir()
    prepare_local_training(resumed, destination)
    assert (destination / "run/weights/last.pt").read_bytes() == b"weights"
    assert (root / "run/weights/last.pt").exists()
    with pytest.raises(ValueError, match="another worker"):
        prepare_local_training(
            replace(resumed, worker_id="another-worker"), destination
        )
    with pytest.raises(ValueError, match="explicitly restart"):
        prepare_local_training(
            replace(resumed, snapshot_id="another-snapshot"), destination
        )
    (root / "run/weights/last.pt").unlink()
    with pytest.raises(ValueError, match="explicitly restart"):
        prepare_local_training(resumed, destination)


def test_final_artifact_uses_bounded_parts_and_retries_only_failed_requests(
    tmp_path, monkeypatch, recipe
):
    from hashlib import sha256

    monkeypatch.setattr(training_worker, "ARTIFACT_PART_BYTES", 64)
    monkeypatch.setattr("seedctl.worker.connection.time.sleep", lambda _: None)
    payload = b"weights" * 40
    weights = tmp_path / "weights.pt"
    weights.write_bytes(payload)
    bundle = tmp_path / "completion.json"
    descriptor = {"bytes": len(payload), "digest": sha256(payload).hexdigest()}
    bundle.write_text(json.dumps(completion(weights, recipe)))
    requests = []
    stored = {}
    completions = 0

    def respond(request):
        nonlocal completions
        if request.method == "PUT":
            assert request.url.path.endswith("/artifact-parts")
            part = int(request.url.params["part"])
            requests.append(part)
            assert len(request.content) <= 64
            assert (
                request.headers["x-artifact-part-sha256"]
                == sha256(request.content).hexdigest()
            )
            if part == 1 and requests.count(1) == 1:
                return httpx.Response(503)
            stored[part] = request.content
            return httpx.Response(204)
        assert request.url.path.endswith("/artifact")
        assert json.loads(request.content)["weights"] == descriptor
        assert b"".join(stored[i] for i in range(len(stored))) == payload
        completions += 1
        if completions == 1:
            raise httpx.ReadTimeout("lost publication response")
        return httpx.Response(200, json={})

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    try:
        TrainingClient(worker).publish_artifact(
            TrainingClaim.from_document(_run()), tmp_path
        )
    finally:
        worker.close()
    assert requests[:4] == [0, 1, 1, 2]
    assert requests.count(0) == 1
    assert completions == 2


@pytest.mark.parametrize("cancelled", [False, True])
def test_retry_delivers_retained_bundle_without_training_again(
    tmp_path, monkeypatch, cancelled, recipe, processes
):
    from dataclasses import replace

    from seedctl.training.documents import TrainingCheckpoint
    from seedctl.worker.local_training import prepare_local_training

    claim = TrainingClaim.from_document(_run())
    source = tmp_path / "training-runs/train-one-1"
    source.mkdir(parents=True)
    prepare_local_training(claim, source)
    (source / "artifact").mkdir()
    (source / "artifact/weights.pt").write_bytes(b"finished")
    (source / "artifact/completion.json").write_text(
        json.dumps(completion(source / "artifact/weights.pt", recipe))
    )
    resumed = replace(
        claim,
        attempt=2,
        checkpoint=TrainingCheckpoint(attempt=1, epoch=3, worker_id=claim.worker_id),
    )
    monkeypatch.setattr(
        training_worker, "keep_work", lambda *a, **kw: nullcontext(lambda: cancelled)
    )
    monkeypatch.setattr(
        training_worker,
        "run_training_process",
        lambda *a, **kw: pytest.fail("finished weights must not retrain"),
    )
    calls = []

    def respond(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={})

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    images = ImageCache(tmp_path / "images")
    try:
        with (
            pytest.raises(YoloTrainingInterruptedError) if cancelled else nullcontext()
        ):
            training_worker.serve_training_claim(
                TrainingClient(worker),
                resumed,
                tmp_path,
                "cpu",
                images,
                stopped=threading.Event(),
                processes=processes,
            )
    finally:
        images.close()
        worker.close()
    if cancelled:
        assert not any(path.endswith(("artifact-parts", "artifact")) for path in calls)
        assert (tmp_path / "training-runs/train-one-2/artifact/weights.pt").exists()
        return
    assert any(path.endswith("artifact-parts") for path in calls)
    assert not any(path.endswith(("epochs", "checkpoint")) for path in calls)
    assert not (tmp_path / "training-runs/train-one-2").exists()


def test_epoch_reports_no_weight_bytes_and_interruption_retains_local_state(
    tmp_path, monkeypatch, processes
):
    monkeypatch.setattr(
        training_worker, "keep_work", lambda *a, **kw: nullcontext(lambda: False)
    )
    monkeypatch.setattr(
        training_worker,
        "materialize_snapshot",
        lambda *a, **kw: tmp_path / "dataset.yaml",
    )
    calls = []

    def respond(request):
        calls.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={})

    def train(_dataset, output, **options):
        (output / "weights").mkdir(parents=True)
        (output / "weights/last.pt").write_bytes(b"local optimizer and weights")
        (output / "weights/best.pt").write_bytes(b"local best weights")
        (output / "epochs.jsonl").write_text('{"epoch": 1}\n')
        options["on_training_start"]()
        options["on_epoch"](
            EpochReport(
                epoch=1,
                train=DetectionLosses(1, 1, 1),
                val=DetectionLosses(1, 1, 1),
                precision=0.5,
                recall=0.5,
                map50=0.5,
                map50_to_95=0.3,
                fitness=0.3,
                learning_rate=0.001,
            )
        )
        raise YoloTrainingInterruptedError("paused")

    monkeypatch.setattr(training_worker, "run_training_process", train)
    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    images = ImageCache(tmp_path / "images")
    try:
        with pytest.raises(YoloTrainingInterruptedError):
            training_worker.serve_training_claim(
                TrainingClient(worker),
                TrainingClaim.from_document(_run()),
                tmp_path,
                "cpu",
                images,
                stopped=threading.Event(),
                processes=processes,
            )
    finally:
        images.close()
        worker.close()
    assert all(path.endswith(("phase", "epochs")) for path, _ in calls)
    assert [body["epoch"] for path, body in calls if path.endswith("epochs")] == [1]
    assert (tmp_path / "training-runs/train-one-1/run/weights/last.pt").exists()


def test_local_recovery_copy_is_atomic_and_retryable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from dataclasses import replace

    from seedctl.training.documents import TrainingCheckpoint
    from seedctl.worker import local_training

    claim = TrainingClaim.from_document(_run())
    source = tmp_path / "train-one-1"
    source.mkdir()
    local_training.prepare_local_training(claim, source)
    (source / "artifact").mkdir()
    (source / "artifact/weights.pt").write_bytes(b"complete weights")
    resumed = replace(
        claim,
        attempt=2,
        checkpoint=TrainingCheckpoint(attempt=1, epoch=1, worker_id=claim.worker_id),
    )
    destination = tmp_path / "train-one-2"
    destination.mkdir()

    def interrupted_copy(_source, staging, **_options):
        (staging / "weights.pt").write_bytes(b"partial")
        raise OSError("disk unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(local_training.shutil, "copytree", interrupted_copy)
        with pytest.raises(ValueError, match="missing or invalid"):
            local_training.prepare_local_training(resumed, destination)
    assert list(destination.iterdir()) == []
    assert (source / "artifact/weights.pt").read_bytes() == b"complete weights"

    local_training.prepare_local_training(resumed, destination)
    assert (destination / "artifact/weights.pt").read_bytes() == b"complete weights"


def test_training_claim_follows_shared_attempt_and_worker_id_bounds() -> None:
    document = _run()
    document["attempt"] = 0
    document["state"] = {
        "status": "running",
        "workerId": "w" * 128,
        "sessionId": "trainer-session",
        "phase": "preparing",
        "progress": 0.0,
    }
    claim = TrainingClaim.from_document(document)
    assert claim.attempt == 0
    assert claim.worker_id == "w" * 128
    document["attempt"] = -1
    with pytest.raises(ValueError, match="training run.attempt.*shared contract"):
        TrainingClaim.from_document(document)
    document["attempt"] = 0
    document["state"] = {**document["state"], "workerId": "w" * 129}
    with pytest.raises(ValueError, match="training run.state.*shared contract"):
        TrainingClaim.from_document(document)


@pytest.mark.parametrize("precision", [float("nan"), 1.1])
def test_epoch_report_rejects_invalid_metrics_before_send(precision):
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200)

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    report = EpochReport(
        epoch=1,
        train=DetectionLosses(1, 1, 1),
        val=DetectionLosses(1, 1, 1),
        precision=precision,
        recall=0.5,
        map50=0.5,
        map50_to_95=0.5,
        fitness=0.5,
        learning_rate=0.001,
    )
    try:
        with pytest.raises(ValueError, match="precision"):
            TrainingClient(worker).report_epoch(
                TrainingClaim.from_document(_run()), report
            )
    finally:
        worker.close()
    assert requests == []


def test_publication_validates_the_document_read_from_disk(tmp_path, recipe):
    weights = tmp_path / "weights.pt"
    weights.write_bytes(b"weights")
    document = completion(weights, recipe)
    document["inference"]["confidence"] = 2
    bundle = tmp_path / "completion.json"
    bundle.write_text(json.dumps(document))
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200)

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    try:
        with pytest.raises(ValueError, match="confidence"):
            TrainingClient(worker).publish_artifact(
                TrainingClaim.from_document(_run()), tmp_path
            )
    finally:
        worker.close()
    assert requests == []


@pytest.mark.parametrize("violation", ["duplicate", "dimensions", "class"])
def test_snapshot_rejects_inconsistent_annotation_sets(violation):
    images = [
        _snapshot_image("1" * 64, "train", [{"x": 1, "y": 1, "width": 2, "height": 2}]),
        _snapshot_image("2" * 64, "val", []),
    ]
    document = _snapshot(images)
    if violation == "duplicate":
        images[1] = images[0]
        reason = "more than once"
    elif violation == "dimensions":
        images[0]["width"] = 101
        reason = "dimensions differ"
    else:
        document["classes"] = ["other"]
        reason = "unknown class"
    with pytest.raises(ValueError, match=reason):
        TrainingSnapshot.from_document(document)


def test_claim_rejects_another_worker_session():
    document = _run()
    state = document["state"]
    assert isinstance(state, dict)
    state["sessionId"] = "another-session"
    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"run": document})
        ),
    )
    try:
        with pytest.raises(ValueError, match="another worker session"):
            TrainingClient(worker).claim()
    finally:
        worker.close()


def test_snapshot_frames_images_only_for_a_dish_area() -> None:
    coverage = {
        "kind": "dish",
        "circle": {"x": 50.0, "y": 40.0, "radius": 30.0},
        "margin": 0.15,
    }
    framed: dict[str, Any] = {
        **_snapshot_image("1" * 64, "train", []),
        "coverage": coverage,
    }
    whole: dict[str, Any] = _snapshot_image("2" * 64, "val", [])
    snapshot = TrainingSnapshot.from_document(
        {**_snapshot([framed, whole]), "area": "dish"}
    )
    assert snapshot.area == "dish"
    assert snapshot.area == "dish"
    assert snapshot.images[0].coverage is not None
    assert snapshot.images[0].coverage.to_dict() == coverage
    assert snapshot.images[1].coverage is None
    unframed = {**framed, "coverage": None}
    assert TrainingSnapshot.from_document(_snapshot([unframed, whole])).area == (
        "image"
    )
    with pytest.raises(
        ValueError, match="frames an image to a dish under an image area"
    ):
        TrainingSnapshot.from_document(_snapshot([framed, whole]))


def test_materialized_dataset_is_exported_in_the_snapshot_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    images = {}
    for variant in range(2):
        pixels = encoded_image(variant=variant)
        images[write_blob(tmp_path / "unused", pixels)] = pixels
    framed_digest, whole_digest = images
    coverage = {
        "kind": "dish",
        "circle": {"x": 50.0, "y": 40.0, "radius": 30.0},
        "margin": 0.15,
    }
    framed: dict[str, Any] = {
        **_snapshot_image(framed_digest, "train", []),
        "coverage": coverage,
    }
    snapshot = TrainingSnapshot.from_document(
        {
            **_snapshot([framed, _snapshot_image(whole_digest, "val", [])]),
            "area": "dish",
        }
    )
    exports: list[dict[str, Any]] = []

    def export(dataset_images, classes, output, **options):
        exports.append(
            {"coverage": [image.coverage for image in dataset_images], **options}
        )
        Path(output).mkdir(parents=True)
        (Path(output) / "dataset.yaml").write_text("")

    monkeypatch.setattr(training_worker, "export_dataset_images", export)

    class Client:
        def fetch_snapshot(self, _claim: TrainingClaim):
            return snapshot

        def download_image(
            self, _claim: TrainingClaim, digest: str, **_options
        ) -> bytes:
            return images[digest]

    cache = ImageCache(tmp_path / "images")
    materialize_snapshot(
        Client(),  # type: ignore[arg-type]
        TrainingClaim.from_document(_run()),
        tmp_path / "dataset",
        images=cache,
        cancelled=lambda: False,
    )
    cache.close()
    [export_call] = exports
    assert export_call["area"] == "dish"
    assert export_call["link_images"] is True
    assert [c.to_dict() if c else None for c in export_call["coverage"]] == [
        coverage,
        None,
    ]


def test_stopping_aborts_in_flight_training_image_download(tmp_path: Path) -> None:
    train_pixels = encoded_image(variant=0)
    val_pixels = encoded_image(variant=1)
    digest = write_blob(tmp_path / "unused", train_pixels)
    val_digest = write_blob(tmp_path / "unused", val_pixels)
    snapshot = _snapshot(
        [
            _snapshot_image(digest, "train", []),
            _snapshot_image(val_digest, "val", []),
        ]
    )
    started = threading.Event()
    stopped = threading.Event()

    class SlowStream(httpx.SyncByteStream):
        def __iter__(self):
            started.set()
            for _ in range(100):
                time.sleep(0.05)
                yield b"x"

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/snapshot"):
            return httpx.Response(200, json=snapshot)
        if request.url.path.endswith(f"/images/{digest}") or request.url.path.endswith(
            f"/images/{val_digest}"
        ):
            return httpx.Response(200, stream=SlowStream())
        return httpx.Response(404)

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    client = TrainingClient(worker)
    cache = ImageCache(tmp_path / "images")
    claim = TrainingClaim.from_document(_run())
    outcome: list[BaseException] = []

    def run() -> None:
        try:
            materialize_snapshot(
                client,
                claim,
                tmp_path / "dataset",
                images=cache,
                cancelled=stopped.is_set,
            )
        except BaseException as error:  # noqa: BLE001
            outcome.append(error)

    try:
        thread = threading.Thread(target=run)
        thread.start()
        assert started.wait(5), f"download never started; outcome={outcome!r}"
        stopped_at = time.monotonic()
        stopped.set()
        thread.join(timeout=5)
        assert not thread.is_alive()
        cache.close()
        elapsed = time.monotonic() - stopped_at
        assert elapsed < 2.0
        assert len(outcome) == 1
        assert isinstance(outcome[0], YoloTrainingInterruptedError)
    finally:
        cache.close()
        worker.close()
