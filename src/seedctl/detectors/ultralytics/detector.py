from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from importlib.metadata import version
from pathlib import Path
from typing import Any

import numpy as np

from seedctl.contracts import annotation
from seedctl.contracts.annotation import BoundingBox
from seedctl.contracts.coverage import MODEL_AREAS, ImageCoverage, ModelArea
from seedctl.contracts.inference import YOLO_IOU
from seedctl.detectors import contract
from seedctl.detectors.contract import (
    DetectionInstance,
    DetectionProducer,
    DetectionResult,
    RuntimeDescriptor,
    adapter_fingerprint,
)
from seedctl.detectors.ultralytics.hardware import hardware_profile
from seedctl.detectors.ultralytics.runtime import load_yolo
from seedctl.image_geometry import tiles
from seedctl.image_geometry.tiles import Tile, Tiling
from seedctl.image_geometry.window import PixelWindow, coverage_window
from seedctl.io.image_io import read_image


@dataclass(frozen=True)
class YoloInferenceSettings:
    confidence: float
    image_size: int
    # Per-tile limit when tiled.
    max_detections: int
    end_to_end: bool
    area: ModelArea
    tile_size: int | None = None
    agnostic_nms: bool = False

    def __post_init__(self) -> None:
        if self.area not in MODEL_AREAS:
            raise ValueError(f"Unknown inference area: {self.area!r}")

    @classmethod
    def decode(cls, document: dict[str, Any], context: str) -> YoloInferenceSettings:
        return cls(
            document["confidence"],
            document["imageSize"],
            document["maxDetections"],
            document["endToEnd"],
            document["area"],
            document.get("tileSize"),
            bool(document.get("agnosticNms", False)),
        )

    @property
    def tiling(self) -> Tiling:
        return Tiling.reading(self.image_size, self.tile_size)

    def to_dict(self) -> dict[str, object]:
        settings: dict[str, object] = {
            "area": self.area,
            "confidence": self.confidence,
            "imageSize": self.image_size,
            "maxDetections": self.max_detections,
            "endToEnd": self.end_to_end,
        }
        if self.tile_size is not None:
            settings["tileSize"] = self.tile_size
        if self.agnostic_nms:
            settings["agnosticNms"] = True
        return settings

    def digest_settings(self, *, legacy: bool) -> bytes:
        """Canonical JSON matching the registry's ECMAScript number encoding."""
        settings = self.to_dict()
        if legacy:
            settings.pop("area")
        confidence = Decimal(str(self.confidence))
        if not confidence:
            number = "0"
        elif confidence < Decimal("1e-6"):
            mantissa, exponent = format(confidence, "e").split("e")
            number = f"{mantissa}e{int(exponent)}"
        else:
            number = format(confidence.normalize(), "f")
        items = (
            f"{json.dumps(key)}:{number if key == 'confidence' else json.dumps(value)}"
            for key, value in sorted(settings.items())
        )
        return ("{" + ",".join(items) + "}").encode()


def ultralytics_runtime_descriptor() -> RuntimeDescriptor:
    return RuntimeDescriptor(
        fingerprint=adapter_fingerprint(
            b"\0ultralytics\0" + version("ultralytics").encode(),
            {
                "contract.py": Path(contract.__file__),
                "annotation.py": Path(annotation.__file__),
                "detector.py": Path(__file__),
                "tiles.py": Path(tiles.__file__),
            },
        ),
    )


@dataclass
class UltralyticsDetector:
    weights: Path
    settings: YoloInferenceSettings
    class_names: tuple[str, ...]
    device: str | None
    legacy_digest: bool = False
    _model: Any = field(default=None, init=False, repr=False)
    _runtime: type = field(init=False, repr=False)
    _artifact_digest: str = field(init=False, repr=False)
    _runtime_descriptor: RuntimeDescriptor = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self.weights = self.weights.resolve()
        if not self.weights.is_file():
            raise FileNotFoundError(self.weights)
        self._runtime = load_yolo()
        with self.weights.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256")
        digest.update(b"\0")
        digest.update(self.settings.digest_settings(legacy=self.legacy_digest))
        self._artifact_digest = digest.hexdigest()
        self._runtime_descriptor = ultralytics_runtime_descriptor()

    @property
    def artifact_digest(self) -> str:
        return self._artifact_digest

    @property
    def runtime(self) -> RuntimeDescriptor:
        return self._runtime_descriptor

    def _predictor(self) -> Any:
        if self._model is None:
            model = self._runtime(str(self.weights))
            names = getattr(model, "names", None)
            if isinstance(names, dict) and set(names) == set(range(len(names))):
                artifact_classes = tuple(names[index] for index in range(len(names)))
            else:
                raise RuntimeError("YOLO weights do not declare an ordered class list")
            if artifact_classes != self.class_names:
                raise RuntimeError(
                    "YOLO weight classes differ from the assigned model: "
                    f"{artifact_classes!r} != {self.class_names!r}"
                )
            self._model = model
        return self._model

    def validate_weights(self) -> None:
        self._predictor()

    def _window(
        self, coverage: ImageCoverage | None, width: int, height: int
    ) -> PixelWindow:
        if coverage is None:
            return PixelWindow.whole(width, height)
        if self.settings.area == "image":
            raise ValueError("An image version reads no dish coverage")
        return coverage_window(coverage, width, height)

    def _predict_options(
        self, source: np.ndarray | list[np.ndarray], *, batch: int | None = None
    ) -> dict[str, object]:
        options: dict[str, object] = {
            "source": source,
            "conf": self.settings.confidence,
            "imgsz": self.settings.tiling.tile,
            "max_det": self.settings.max_detections,
            "end2end": self.settings.end_to_end,
            "iou": YOLO_IOU,
            "verbose": False,
        }
        if batch is not None:
            options["batch"] = batch
        if self.settings.agnostic_nms:
            options["agnostic_nms"] = True
        if self.device is not None:
            options["device"] = self.device
        return options

    def _decode_result(
        self, result: Any, pixels: np.ndarray
    ) -> Iterator[tuple[str, float, BoundingBox]]:
        if tuple(map(int, result.orig_shape)) != pixels.shape[:2]:
            raise RuntimeError("YOLO read an image of another size")
        if result.boxes is None:
            return
        height, width = pixels.shape[:2]
        boxes = np.asarray(result.boxes.xyxy.cpu().numpy())
        scores = np.asarray(result.boxes.conf.cpu().numpy())
        classes = np.asarray(result.boxes.cls.cpu().numpy())
        if (
            boxes.ndim != 2
            or boxes.shape[1] != 4
            or scores.shape != boxes.shape[:1]
            or classes.shape != boxes.shape[:1]
        ):
            raise RuntimeError("YOLO returned invalid detection boxes")
        for coordinates, score, class_id in zip(boxes, scores, classes, strict=True):
            x1, y1, x2, y2 = map(float, coordinates)
            numeric_class = float(class_id)
            class_index = int(numeric_class)
            if numeric_class != class_index or not 0 <= class_index < len(
                self.class_names
            ):
                raise RuntimeError(f"YOLO returned unknown class index {numeric_class}")
            left = min(max(x1, 0.0), float(width))
            top = min(max(y1, 0.0), float(height))
            right = min(max(x2, 0.0), float(width))
            bottom = min(max(y2, 0.0), float(height))
            if right > left and bottom > top:
                yield (
                    self.class_names[class_index],
                    float(score),
                    BoundingBox(left, top, right - left, bottom - top),
                )

    def _read(self, pixels: np.ndarray) -> Iterator[tuple[str, float, BoundingBox]]:
        results = self._predictor().predict(**self._predict_options(pixels))
        if len(results) != 1:
            raise RuntimeError("YOLO must return exactly one result for one image")
        yield from self._decode_result(results[0], pixels)

    def _read_batch(
        self, tiles_pixels: Sequence[np.ndarray]
    ) -> Iterator[Iterator[tuple[str, float, BoundingBox]]]:
        if len(tiles_pixels) == 1:
            yield self._read(tiles_pixels[0])
            return
        batch_list = list(tiles_pixels)
        results = self._predictor().predict(
            **self._predict_options(batch_list, batch=len(batch_list))
        )
        if len(results) != len(batch_list):
            raise RuntimeError(
                "YOLO must return exactly one result for each batched tile"
            )
        for result, pixels in zip(results, batch_list, strict=True):
            yield self._decode_result(result, pixels)

    def _predict_tiles(
        self, frame: np.ndarray, planned_tiles: Sequence[Tile]
    ) -> Iterator[tuple[Tile, Iterator[tuple[str, float, BoundingBox]]]]:
        if len(planned_tiles) == 1:
            tile = planned_tiles[0]
            yield tile, self._read(tile.window.of(frame))
            return
        infer_batch = hardware_profile(
            self.device, tile_size=self.settings.tiling.tile
        ).infer_batch
        for start in range(0, len(planned_tiles), infer_batch):
            chunk = planned_tiles[start : start + infer_batch]
            chunk_pixels = [
                np.ascontiguousarray(tile.window.of(frame)) for tile in chunk
            ]
            yield from zip(chunk, self._read_batch(chunk_pixels), strict=True)

    def predict(
        self,
        image_path: Path,
        digest: str,
        producer: DetectionProducer,
        coverage: ImageCoverage | None,
    ) -> DetectionResult:
        pixels = read_image(image_path)
        height, width = pixels.shape[:2]
        window = self._window(coverage, width, height)
        tiling = self.settings.tiling
        frame = tiling.scale(window.of(pixels))
        frame_height, frame_width = frame.shape[:2]
        scale_x, scale_y = frame_width / window.width, frame_height / window.height
        planned_tiles = (
            tiling.tiles_for_dish(frame_width, frame_height, coverage, window)
            if coverage is not None
            else tiling.tiles(frame_width, frame_height)
        )

        instances: list[DetectionInstance] = []
        for tile, detections in self._predict_tiles(frame, planned_tiles):
            for class_name, score, found in detections:
                box = tile.window.restore(found)
                if not tile.owns(box.x + box.width / 2, box.y + box.height / 2):
                    continue
                instances.append(
                    DetectionInstance(
                        instance_id=str(len(instances)),
                        class_name=class_name,
                        bbox=window.restore(
                            BoundingBox(
                                box.x / scale_x,
                                box.y / scale_y,
                                box.width / scale_x,
                                box.height / scale_y,
                            )
                        ),
                        score=score,
                    )
                )
        return DetectionResult(
            digest=digest,
            width=width,
            height=height,
            producer=producer,
            instances=tuple(instances),
        )
