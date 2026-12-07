from __future__ import annotations

import hashlib
import json
from dataclasses import astuple
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
from conftest import encoded_image

from seedctl.contracts.coverage import ImageCoverage
from seedctl.detectors.contract import DetectionProducer
from seedctl.detectors.ultralytics import detector as ultralytics_module
from seedctl.detectors.ultralytics.detector import (
    UltralyticsDetector,
    YoloInferenceSettings,
)


class _Tensor:
    def __init__(self, values: list[float] | list[list[float]]) -> None:
        self._values = np.asarray(values, dtype=float)

    def cpu(self) -> _Tensor:
        return self

    def numpy(self) -> np.ndarray:
        return self._values


def _fake_yolo(calls: list[dict[str, Any]], boxes: list[list[float]]) -> type:
    class FakeYolo:
        def __init__(self, weights: str) -> None:
            self.weights = weights
            self.names = {0: "seed", 1: "germinated"}

        def predict(self, **options: object) -> list[object]:
            calls.append(options)
            source = options["source"]
            items = source if isinstance(source, list) else [source]
            results = []
            for item in items:
                assert isinstance(item, np.ndarray)
                found = SimpleNamespace(
                    xyxy=_Tensor(boxes),
                    conf=_Tensor([0.9, 0.8, 0.7][: len(boxes)]),
                    cls=_Tensor([0.0, 1.0, 0.0][: len(boxes)]),
                )
                results.append(SimpleNamespace(orig_shape=item.shape[:2], boxes=found))
            return results

    return FakeYolo


def _source(tmp_path: Path, width: int = 100, height: int = 80) -> Path:
    source = tmp_path / "source.avif"
    source.write_bytes(encoded_image(width, height))
    return source


def test_yolo_detector_uses_published_inference_settings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(
        ultralytics_module,
        "load_yolo",
        lambda: _fake_yolo(
            calls,
            [
                [-2.0, 5.0, 12.0, 25.0],
                [30.0, 40.0, 35.0, 45.0],
                [99.0, 79.0, 105.0, 90.0],
            ],
        ),
    )
    detector = UltralyticsDetector(
        _weights(tmp_path),
        YoloInferenceSettings(0.42, 100, 500, False, "image"),
        ("seed", "germinated"),
        device="mps",
    )
    producer = DetectionProducer(
        "set.yolo-v1", detector.artifact_digest, detector.runtime
    )

    result = detector.predict(_source(tmp_path), "c" * 64, producer, None)

    assert len(detector.runtime.fingerprint) == 64
    assert result.producer == producer
    assert (result.width, result.height) == (100, 80)
    [options] = calls
    assert options.pop("source").shape == (80, 100, 3)
    assert options == {
        "conf": 0.42,
        "imgsz": 100,
        "max_det": 500,
        "end2end": False,
        "iou": 0.7,
        "verbose": False,
        "device": "mps",
    }
    assert [instance.to_dict() for instance in result.instances] == [
        {
            "id": "0",
            "class": "seed",
            "bbox": {"x": 0.0, "y": 5.0, "width": 12.0, "height": 20.0},
            "score": 0.9,
        },
        {
            "id": "1",
            "class": "germinated",
            "bbox": {"x": 30.0, "y": 40.0, "width": 5.0, "height": 5.0},
            "score": 0.8,
        },
        {
            "id": "2",
            "class": "seed",
            "bbox": {"x": 99.0, "y": 79.0, "width": 1.0, "height": 1.0},
            "score": 0.7,
        },
    ]
    assert "diagnostics" not in result.to_dict()


def test_dish_version_reads_the_covered_frame_and_answers_in_image_pixels(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(
        ultralytics_module,
        "load_yolo",
        lambda: _fake_yolo(calls, [[-3.0, 2.0, 10.0, 12.0], [40.0, 30.0, 70.0, 50.0]]),
    )
    detector = UltralyticsDetector(
        _weights(tmp_path),
        YoloInferenceSettings(0.42, 184, 500, False, "dish"),
        ("seed", "germinated"),
        device=None,
    )
    producer = DetectionProducer(
        "set.yolo-v1", detector.artifact_digest, detector.runtime
    )
    source = _source(tmp_path, 200, 160)
    coverage = ImageCoverage(x=120.0, y=80.0, radius=40.0, margin=0.15)

    framed = detector.predict(source, "c" * 64, producer, coverage)

    [options] = calls
    assert options["source"].shape == (184, 184, 3)
    assert (framed.width, framed.height) == (200, 160)
    assert [astuple(instance.bbox) for instance in framed.instances] == [
        pytest.approx((74.0, 35.0, 5.0, 5.0)),
        pytest.approx((94.0, 49.0, 15.0, 10.0)),
    ]
    whole = detector.predict(source, "c" * 64, producer, None)
    assert calls[-1]["source"].shape == (148, 184, 3)
    assert astuple(whole.instances[0].bbox) == pytest.approx(
        (0.0, 2.0 * 160 / 148, 10.0 * 200 / 184, 10.0 * 160 / 148)
    )
    assert "diagnostics" not in whole.to_dict()


def test_a_tiled_version_answers_once_for_what_neighbouring_tiles_both_find(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(
        ultralytics_module,
        "load_yolo",
        lambda: _fake_yolo(calls, [[4.0, 4.0, 12.0, 12.0], [50.0, 4.0, 58.0, 12.0]]),
    )
    detector = UltralyticsDetector(
        _weights(tmp_path),
        YoloInferenceSettings(0.42, 100, 500, False, "image", 64),
        ("seed", "germinated"),
        device=None,
    )
    producer = DetectionProducer(
        "set.yolo-v1", detector.artifact_digest, detector.runtime
    )

    result = detector.predict(_source(tmp_path, 100, 64), "c" * 64, producer, None)

    # Tiles at x=0 and x=36 batch together and split ownership at x=50, dropping overlapping detections.
    [call] = calls
    assert [tile.shape for tile in call["source"]] == [(64, 64, 3)] * 2
    assert call["batch"] == 2
    assert call["imgsz"] == 64
    assert [astuple(instance.bbox) for instance in result.instances] == [
        (4.0, 4.0, 8.0, 8.0),
        (86.0, 4.0, 8.0, 8.0),
    ]
    assert [instance.instance_id for instance in result.instances] == ["0", "1"]


def test_tiled_dish_inference_prunes_empty_corners_and_forwards_agnostic_nms(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(
        ultralytics_module,
        "load_yolo",
        lambda: _fake_yolo(calls, [[10.0, 10.0, 20.0, 20.0]]),
    )
    detector = UltralyticsDetector(
        _weights(tmp_path),
        YoloInferenceSettings(
            0.25, 512, 300, False, "dish", tile_size=64, agnostic_nms=True
        ),
        ("seed", "germinated"),
        device="cpu",
    )
    producer = DetectionProducer(
        "set.yolo-v2", detector.artifact_digest, detector.runtime
    )
    # Circle inside a 300x300 image scaled to 512x512 (9x9 grid): corner cores lie outside radius*1.08.
    coverage = ImageCoverage(x=150.0, y=150.0, radius=100.0, margin=0.15)
    detector.predict(_source(tmp_path, 300, 300), "d" * 64, producer, coverage)

    full_grid = detector.settings.tiling.tiles(512, 512)
    batched_tiles = sum(
        len(call["source"]) if isinstance(call["source"], list) else 1 for call in calls
    )
    assert batched_tiles < len(full_grid)
    assert all(call.get("agnostic_nms") is True for call in calls)
    assert detector.settings.to_dict()["agnosticNms"] is True
    assert b'"agnosticNms":true' in detector.settings.digest_settings(legacy=False)


def test_image_version_refuses_a_frame(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ultralytics_module, "load_yolo", lambda: _fake_yolo([], []))
    detector = UltralyticsDetector(
        _weights(tmp_path),
        YoloInferenceSettings(0.42, 768, 500, False, "image"),
        ("seed", "germinated"),
        device=None,
    )
    producer = DetectionProducer(
        "set.yolo-v1", detector.artifact_digest, detector.runtime
    )
    with pytest.raises(ValueError, match="image version reads no dish"):
        detector.predict(
            _source(tmp_path),
            "c" * 64,
            producer,
            ImageCoverage(50.0, 40.0, 30.0, 0.15),
        )
    with pytest.raises(ValueError, match="Unknown inference area"):
        YoloInferenceSettings(0.42, 768, 500, False, "panorama")  # type: ignore[arg-type]


def test_yolo_detector_binds_weight_classes_to_the_model(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FakeYolo:
        def __init__(self, _weights: str) -> None:
            self.names = {0: "germinated", 1: "seed"}

    monkeypatch.setattr(ultralytics_module, "load_yolo", lambda: FakeYolo)
    detector = UltralyticsDetector(
        _weights(tmp_path),
        YoloInferenceSettings(0.42, 768, 500, False, "image"),
        ("seed", "germinated"),
        device=None,
    )
    producer = DetectionProducer(
        "set.yolo-v1", detector.artifact_digest, detector.runtime
    )

    with pytest.raises(RuntimeError, match="weight classes differ"):
        detector.predict(_source(tmp_path), "c" * 64, producer, None)


def test_yolo_fingerprint_covers_weights_and_inference_settings(tmp_path: Path) -> None:
    weights = _weights(tmp_path)
    baseline = UltralyticsDetector(
        weights,
        YoloInferenceSettings(0.42, 768, 500, False, "image"),
        ("seed",),
        device=None,
    )
    changed = UltralyticsDetector(
        weights,
        YoloInferenceSettings(0.5, 768, 500, False, "image"),
        ("seed",),
        device=None,
    )
    framed = UltralyticsDetector(
        weights,
        YoloInferenceSettings(0.42, 768, 500, False, "dish"),
        ("seed",),
        device=None,
    )

    expected = hashlib.sha256(
        b"weights\0"
        + json.dumps(
            baseline.settings.to_dict(), sort_keys=True, separators=(",", ":")
        ).encode()
    ).hexdigest()
    assert baseline.artifact_digest == expected
    assert baseline.artifact_digest != changed.artifact_digest
    assert "tileSize" not in baseline.settings.to_dict()
    tiled = UltralyticsDetector(
        weights,
        YoloInferenceSettings(0.42, 768, 500, False, "image", 384),
        ("seed",),
        device=None,
    )
    assert tiled.settings.to_dict()["tileSize"] == 384
    assert tiled.artifact_digest != baseline.artifact_digest
    assert framed.artifact_digest != baseline.artifact_digest
    assert baseline.runtime == changed.runtime


@pytest.mark.parametrize(
    ("confidence", "encoded"),
    [(1.0, "1"), (-0.0, "0"), (1e-6, "0.000001"), (1.5e-7, "1.5e-7")],
)
def test_digest_settings_match_registry_number_encoding(confidence, encoded) -> None:
    settings = YoloInferenceSettings(confidence, 768, 500, False, "dish")
    numeric = (
        f'"confidence":{encoded},"endToEnd":false,"imageSize":768,"maxDetections":500'
    )
    assert settings.digest_settings(legacy=True) == ("{" + numeric + "}").encode()
    assert (
        settings.digest_settings(legacy=False)
        == ('{"area":"dish",' + numeric + "}").encode()
    )


def _weights(tmp_path: Path) -> Path:
    weights = tmp_path / "run" / "weights" / "best.pt"
    weights.parent.mkdir(parents=True)
    weights.write_bytes(b"weights")
    return weights
