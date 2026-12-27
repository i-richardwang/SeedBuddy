from __future__ import annotations

import json
import logging
import os
import shutil
import threading
import time
from collections.abc import Callable
from concurrent.futures import CancelledError
from hashlib import sha256
from pathlib import Path

from seedctl.contracts.validation import outbound
from seedctl.detectors.ultralytics import (
    DatasetImage,
    EpochReport,
    YoloTrainingInterruptedError,
    export_dataset_images,
)
from seedctl.detectors.ultralytics.checkpoints import LAST_CHECKPOINT
from seedctl.io.files import atomic_directory
from seedctl.io.http import require_success
from seedctl.models.bundle import training_completion, weights_descriptor
from seedctl.training.documents import (
    TrainingClaim,
    TrainingPhase,
    TrainingSnapshot,
)
from seedctl.worker.connection import WorkerRefusedError
from seedctl.worker.images import ImageCache, wait_for
from seedctl.worker.local_training import attempt_directory, prepare_local_training
from seedctl.worker.process import ProcessScope
from seedctl.worker.session import LeaseLostError, WorkerClient, keep_work
from seedctl.worker.training_process import run_training_process

LOGGER = logging.getLogger(__name__)

RUNS_DIRECTORY = "training-runs"
STALE_RUN_SECONDS = 7 * 24 * 60 * 60
ARTIFACT_PART_BYTES = 8 * 1024 * 1024


class TrainingClient:
    def __init__(self, worker: WorkerClient) -> None:
        self.worker = worker

    def _require_own_session(self, claim: TrainingClaim) -> None:
        if claim.session_id != self.worker.session.session_id:
            raise ValueError("Training execution belongs to another worker session")

    def claim(self) -> TrainingClaim | None:
        response = self.worker.request(
            "POST",
            "api/worker/training/claim",
        )
        require_success(response)
        document = response.json()
        if document["run"] is None:
            return None
        claim = TrainingClaim.from_document(document["run"])
        self._require_own_session(claim)
        return claim

    def fetch_snapshot(self, claim: TrainingClaim) -> TrainingSnapshot:
        response = self.worker.request(
            "GET",
            f"api/worker/training/runs/{claim.run_id}/snapshot",
            headers=self.worker.attempt_headers(claim.attempt),
        )
        self.worker.require_current_session(response)
        return TrainingSnapshot.from_document(response.json())

    def enter_phase(self, claim: TrainingClaim, phase: TrainingPhase) -> None:
        response = self.worker.request(
            "POST",
            f"api/worker/training/runs/{claim.run_id}/phase",
            headers=self.worker.attempt_headers(claim.attempt),
            json={"phase": phase},
        )
        self.worker.require_current_session(response)

    def report_epoch(self, claim: TrainingClaim, report: EpochReport) -> None:
        response = self.worker.request(
            "POST",
            f"api/worker/training/runs/{claim.run_id}/epochs",
            headers=self.worker.attempt_headers(claim.attempt),
            json=outbound("training-epoch-report", report.to_dict()),
        )
        self.worker.require_current_session(response)

    def download_image(
        self,
        claim: TrainingClaim,
        digest: str,
        *,
        deadline: float | None = None,
        cancelled: Callable[[], bool] | None = None,
    ) -> bytes:
        response = self.worker.request(
            "GET",
            f"api/worker/training/runs/{claim.run_id}/images/{digest}",
            headers=self.worker.attempt_headers(claim.attempt),
            deadline=deadline,
            cancelled=cancelled,
        )
        self.worker.require_current_session(response)
        return response.content

    def publish_artifact(self, claim: TrainingClaim, directory: Path) -> None:
        document = outbound(
            "training-artifact-completion",
            json.loads((directory / "completion.json").read_text(encoding="utf-8")),
        )
        weights = directory / "weights.pt"
        if weights_descriptor(weights) != document["weights"]:
            raise ValueError("Weights differ from the training completion")
        descriptor = document["weights"]
        headers = self.worker.attempt_headers(claim.attempt)
        url = f"api/worker/training/runs/{claim.run_id}/artifact"
        with weights.open("rb") as stream:
            for part, chunk in enumerate(
                iter(lambda: stream.read(ARTIFACT_PART_BYTES), b"")
            ):
                response = self.worker.request(
                    "PUT",
                    f"{url}-parts",
                    params={**descriptor, "part": part},
                    content=chunk,
                    headers={
                        **headers,
                        "Content-Type": "application/octet-stream",
                        "X-Artifact-Part-SHA256": sha256(chunk).hexdigest(),
                    },
                )
                self.worker.require_current_session(response)
        response = self.worker.request("POST", url, headers=headers, json=document)
        self.worker.require_current_session(response)

    def report_failure(self, claim: TrainingClaim, error: str) -> None:
        response = self.worker.request(
            "POST",
            f"api/worker/training/runs/{claim.run_id}/fail",
            headers=self.worker.attempt_headers(claim.attempt),
            json={"error": error[:2000]},
        )
        if response.status_code == 409:
            return
        require_success(response)


def materialize_snapshot(
    client: TrainingClient,
    claim: TrainingClaim,
    output: Path,
    *,
    images: ImageCache,
    cancelled: Callable[[], bool],
) -> Path:
    if cancelled():
        raise YoloTrainingInterruptedError("training interrupted")
    dataset = output / "dataset.yaml"
    if dataset.is_file():
        # The export publishes atomically, so a dataset that exists is complete.
        return dataset
    snapshot = client.fetch_snapshot(claim)
    started = time.monotonic()

    def fetch(digest: str) -> bytes:
        if cancelled():
            raise YoloTrainingInterruptedError("training interrupted")
        return client.download_image(
            claim,
            digest,
            cancelled=cancelled,
        )

    with images.holding(
        (image.digest for image in snapshot.images),
        fetch,
    ) as pending:
        dataset_images: list[DatasetImage] = []
        for image in snapshot.images:
            try:
                path = wait_for(pending[image.digest], cancelled)
            except CancelledError as error:
                raise YoloTrainingInterruptedError("training interrupted") from error
            dataset_images.append(
                DatasetImage(
                    digest=image.digest,
                    width=image.annotation.width,
                    height=image.annotation.height,
                    instances=image.annotation.instances,
                    split=image.split,
                    file_path=path,
                    coverage=image.coverage,
                )
            )
        LOGGER.info(
            "gathered %d images for %s in %.1fs",
            len(dataset_images),
            claim.run_id,
            time.monotonic() - started,
        )
        export_dataset_images(
            dataset_images,
            snapshot.classes,
            output,
            link_images=True,
            area=snapshot.area,
        )
    return dataset


def _prune_stale_runs(runs: Path) -> None:
    if not runs.is_dir():
        return
    horizon = time.time() - STALE_RUN_SECONDS
    for directory in runs.iterdir():
        if (
            directory.is_dir()
            and not (directory / "artifact").is_dir()
            and not (directory / "run" / LAST_CHECKPOINT).is_file()
            and directory.stat().st_mtime < horizon
        ):
            shutil.rmtree(directory, ignore_errors=True)


def _train_artifact(
    client: TrainingClient,
    claim: TrainingClaim,
    root: Path,
    device: str | None,
    images: ImageCache,
    cancelled: Callable[[], bool],
    processes: ProcessScope,
) -> Path:
    recipe = claim.recipe
    dataset = materialize_snapshot(
        client,
        claim,
        root / "dataset",
        images=images,
        cancelled=cancelled,
    )

    result = run_training_process(
        dataset,
        root / "run",
        parameters=recipe.parameters,
        model=recipe.base_model_reference,
        model_digest=recipe.base_model_digest,
        runtime_version=recipe.runtime_version,
        device=device,
        processes=processes,
        cancelled=cancelled,
        on_training_start=lambda: client.enter_phase(claim, "training"),
        on_epoch=lambda epoch: client.report_epoch(claim, epoch),
        resume_required=claim.checkpoint is not None,
        on_validation_start=lambda: client.enter_phase(claim, "validating"),
    )
    if cancelled():
        raise YoloTrainingInterruptedError("training interrupted")
    exported = json.loads(
        (root / "dataset" / "manifest.json").read_text(encoding="utf-8")
    )
    completion = training_completion(result, exported["area"])
    destination = root / "artifact"
    with atomic_directory(destination) as work:
        shutil.copyfile(result.best_weights, work / "weights.pt")
        (work / "completion.json").write_text(json.dumps(completion), encoding="utf-8")
    return destination


def serve_training_claim(
    client: TrainingClient,
    claim: TrainingClaim,
    work_root: Path,
    device: str | None,
    images: ImageCache,
    stopped: threading.Event,
    processes: ProcessScope,
) -> None:
    runs = work_root / RUNS_DIRECTORY
    _prune_stale_runs(runs)
    root = attempt_directory(runs, claim.run_id, claim.attempt)
    root.mkdir(parents=True, exist_ok=True)
    os.utime(root)  # Reset mtime so stale-run pruning ages from the latest claim.
    try:
        work: dict[str, object] = {
            "kind": "training",
            "runId": claim.run_id,
            "attempt": claim.attempt,
        }
        with keep_work(client.worker, work) as lost:

            def cancelled() -> bool:
                return lost() or stopped.is_set()

            client.enter_phase(claim, "preparing")
            prepare_local_training(claim, root)
            bundle = root / "artifact"
            if not bundle.is_dir():
                bundle = _train_artifact(
                    client, claim, root, device, images, cancelled, processes
                )
            if cancelled():
                raise YoloTrainingInterruptedError("training interrupted")
            client.publish_artifact(claim, bundle)
            shutil.rmtree(root)
    except (YoloTrainingInterruptedError, LeaseLostError, WorkerRefusedError):
        raise
    except Exception as error:
        try:
            client.report_failure(claim, str(error) or type(error).__name__)
        except WorkerRefusedError:
            raise
        except Exception:
            LOGGER.exception("failed to report training run failure")
        raise
    finally:
        if (root / "artifact").is_dir():
            LOGGER.info(
                "Training artifact retained for delivery at %s", root / "artifact"
            )
        elif (root / "run" / LAST_CHECKPOINT).is_file():
            LOGGER.warning(
                "Local training state retained for this worker at %s",
                root,
            )
        else:
            shutil.rmtree(root, ignore_errors=True)
