from __future__ import annotations

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass
from importlib.resources import files
from typing import Any

from seedctl.contracts.validation import validate_wire_contract


@dataclass(frozen=True)
class TrainingRecipe:
    base_model_reference: str
    base_model_digest: str
    parameters: dict[str, Any]
    runtime_version: str

    @classmethod
    def from_document(cls, value: Any, context: str = "recipe") -> TrainingRecipe:
        validate_wire_contract("training-recipe", value, context)
        return cls.decode(value, context)

    @classmethod
    def decode(cls, value: Any, context: str) -> TrainingRecipe:
        return cls(
            base_model_reference=value["baseModel"]["reference"],
            base_model_digest=value["baseModel"]["digest"],
            parameters=value["parameters"],
            runtime_version=value["runtime"]["version"],
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "baseModel": {
                "reference": self.base_model_reference,
                "digest": self.base_model_digest,
            },
            "parameters": self.parameters,
            "runtime": {"framework": "ultralytics", "version": self.runtime_version},
        }


_PLAN = json.loads(
    files("seedctl.contracts")
    .joinpath("training-plan.json")
    .read_text(encoding="utf-8")
)
PRESET_IDS = tuple(_PLAN["presets"])
DEFAULT_PRESET: str = _PLAN["defaultPreset"]


def compile_training_recipe(
    preset_id: str,
    *,
    overrides: Mapping[str, Any] | None = None,
    train_images: int = 0,
    median_frame_long_edge: float | None = None,
) -> TrainingRecipe:
    if preset_id not in PRESET_IDS:
        raise ValueError(f"Unknown training preset: {preset_id}")
    preset = _PLAN["presets"][preset_id]
    base = preset["recipe"]
    parameters = dict(base["parameters"])
    overrides = dict(overrides or {})
    validate_wire_contract("training-overrides", overrides, "overrides")
    if (
        median_frame_long_edge is not None
        and median_frame_long_edge > 0
        and "imgsz" not in overrides
    ):
        step = _PLAN["sizeStep"]
        parameters["imgsz"] = min(
            parameters["imgsz"],
            max(_PLAN["minImageSize"], math.ceil(median_frame_long_edge / step) * step),
        )
    for name, value in overrides.items():
        if value is None:
            parameters.pop(name, None)
        else:
            parameters[name] = value
    tile = parameters.get("tile")
    if tile is None or tile >= parameters["imgsz"]:
        for name in _PLAN["tiledParameters"]:
            parameters.pop(name, None)
    if train_images > 0 and "epochs" not in overrides:
        patches = (
            parameters.get(
                "patches_per_image", math.ceil(parameters["imgsz"] / tile) ** 2
            )
            if "tile" in parameters
            else 1
        )
        nbs = parameters.get(
            "nbs", parameters.get("batch", _PLAN["defaultNominalBatch"])
        )
        steps = max(1, train_images * patches / nbs)
        parameters["epochs"] = min(
            preset["maxEpochs"],
            max(preset["minEpochs"], math.floor(preset["targetSteps"] / steps + 0.5)),
        )
    return TrainingRecipe.from_document({**base, "parameters": parameters})
