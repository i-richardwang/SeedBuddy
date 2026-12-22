from __future__ import annotations

import hashlib
import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from seedctl.corpus.manifest import (
    MANIFEST_SCHEMA_VERSION,
    blob_path,
    manifest_path,
)
from seedctl.models.bundle import weights_descriptor

SEED_CLASSES = ("ungerminated", "germinated")


@pytest.fixture
def processes():
    from seedctl.worker.process import ProcessScope

    with ProcessScope() as scope:
        yield scope


def heartbeat_receipt(
    held: bool | None = None, *, lease_seconds: float = 180
) -> dict[str, Any]:
    """The workbench's answer to a heartbeat; `held` answers for the work the heartbeat named."""
    now = datetime(2026, 8, 27, tzinfo=UTC)
    return {
        "workerId": "trainer",
        "sessionId": "trainer-session",
        "startedAt": now.isoformat(),
        "runtime": {"fingerprint": "a" * 64},
        "hardware": None,
        "lastSeenAt": now.isoformat(),
        "leaseExpiresAt": (now + timedelta(seconds=lease_seconds)).isoformat(),
        "serverTime": now.isoformat(),
        "activeWorkHeld": held,
    }


def annotation_document(
    digest: str,
    boxes: list[dict[str, float]] | None = None,
    *,
    width: int = 100,
    height: int = 80,
) -> dict[str, Any]:
    if boxes is None:
        boxes = [{"x": 10, "y": 20, "width": 8, "height": 6}]
    return {
        "schemaVersion": 1,
        "image": {"digest": digest, "width": width, "height": height},
        "instances": [
            {"id": f"seed-{index + 1}", "class": "ungerminated", "bbox": box}
            for index, box in enumerate(boxes)
        ],
    }


def detection_document(
    digest: str, *, width: int = 1000, height: int = 800
) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "image": {"digest": digest, "width": width, "height": height},
        "producer": {
            "modelVersionId": "set.yolo-v1",
            "artifactDigest": "a" * 64,
            "runtime": {"fingerprint": "b" * 64},
        },
        "instances": [
            {
                "id": "1",
                "class": "ungerminated",
                "bbox": {"x": 96.25, "y": 196.25, "width": 7.5, "height": 7.5},
                "score": 0.9,
            }
        ],
    }


def manifest_entry(
    digest: str,
    *,
    width: int = 100,
    height: int = 80,
    size: int = 1,
    split: str = "train",
    detection: dict[str, Any] | None = None,
    annotation: dict[str, Any] | None = None,
    unclear: bool = False,
) -> dict[str, Any]:
    return {
        "digest": digest,
        "width": width,
        "height": height,
        "filename": f"{digest[:4]}.jpg",
        "bytes": size,
        "split": split,
        "coverage": None,
        "detection": detection,
        "annotation": annotation,
        "unclear": unclear,
    }


def manifest_document(
    model_id: str,
    images: list[dict[str, Any]],
    *,
    tag: str | None = None,
    classes: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "schemaVersion": MANIFEST_SCHEMA_VERSION,
        "tag": tag,
        "model": {
            "id": model_id,
            "classes": classes if classes is not None else list(SEED_CLASSES),
            "area": "image",
        },
        "images": images,
    }


def write_manifest(
    data_root: Path,
    model_id: str,
    images: list[dict[str, Any]],
    *,
    tag: str | None = None,
    classes: list[str] | None = None,
) -> Path:
    path = manifest_path(data_root, model_id, tag)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            manifest_document(
                model_id,
                images,
                tag=tag,
                classes=classes,
            )
        ),
        encoding="utf-8",
    )
    return path


def encoded_image(width: int = 100, height: int = 80, variant: int = 0) -> bytes:
    pixels = np.zeros((height, width, 3), np.uint8)
    pixels[:] = (
        (variant * 37) % 256,
        (variant * 67) % 256,
        (variant * 97) % 256,
    )
    encoded = io.BytesIO()
    Image.fromarray(pixels[..., ::-1]).save(encoded, "AVIF", quality=90)
    return encoded.getvalue()


def write_blob(data_root: Path, data: bytes) -> str:
    digest = hashlib.sha256(data).hexdigest()
    target = blob_path(data_root, digest)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return digest


PARAMETERS = {
    "epochs": 3,
    "patience": 20,
    "batch": 4,
    "imgsz": 768,
    "optimizer": "AdamW",
    "lr0": 0.001,
    "warmup_epochs": 3.0,
    "mosaic": 0.0,
    "mixup": 0.0,
    "copy_paste": 0.0,
    "max_det": 500,
    "seed": 0,
    "deterministic": True,
}


@pytest.fixture
def recipe(request: pytest.FixtureRequest) -> dict[str, Any]:
    filename = getattr(request, "param", "standard.recipe.json")
    path = Path(__file__).parents[1] / "configs/yolo26" / filename
    return json.loads(path.read_text())


def model_bundle(weights: Path, recipe):
    return {
        "schemaVersion": 1,
        "classes": ["seed"],
        "weights": weights_descriptor(weights),
        "inference": {
            "area": "image",
            "confidence": 0.26,
            "imageSize": 1536,
            "maxDetections": 500,
            "endToEnd": False,
        },
        "training": recipe,
        "validation": {
            "precision": 0.5,
            "recall": 0.4,
            "map50": 0.5,
            "map50To95": 0.3,
            "fitness": 0.3,
        },
        "provenance": {
            "corpus": {
                "fingerprint": None,
                "snapshotId": None,
                "description": "Independent experiment",
            },
            "selectedEpoch": 30,
            "codeRevision": None,
            "effectiveParameters": {"nbs": 8},
        },
    }


def decode_annotation(value, context="annotation"):
    from seedctl.contracts.annotation import AnnotationDocument
    from seedctl.contracts.validation import validate_wire_contract

    validate_wire_contract(
        "corpus-manifest",
        manifest_document(
            "test", [manifest_entry(value["image"]["digest"], annotation=value)]
        ),
        context,
    )
    return AnnotationDocument.decode(value, context)


def decode_detection(value, context="detection"):
    from seedctl.contracts.validation import validate_wire_contract
    from seedctl.detectors.contract import DetectionResult

    validate_wire_contract("detection-result", value, context)
    return DetectionResult.decode(value, context)


def decode_model_manifest(value, context="model manifest"):
    from seedctl.contracts.validation import validate_wire_contract
    from seedctl.worker.model_store import ModelManifest

    assignment = json.loads(
        (
            Path(__file__).parent / "fixtures/contracts/inference-assignment-yolo.json"
        ).read_text()
    )
    validate_wire_contract(
        "inference-assignment", {**assignment, "manifest": value}, context
    )
    return ModelManifest.decode(value, context)
