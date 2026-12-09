from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal

from seedctl.contracts.validation import validate_wire_contract

ModelArea = Literal["image", "dish"]
MODEL_AREAS: tuple[ModelArea, ...] = ("image", "dish")


@dataclass(frozen=True)
class ImageCoverage:
    """Dish circle plus fractional radius margin; boxes stay in canonical image pixels."""

    x: float
    y: float
    radius: float
    margin: float

    @classmethod
    def from_document(cls, value: Any, context: str = "coverage") -> ImageCoverage:
        validate_wire_contract("image-coverage", value, context)
        return cls.decode(value, context)

    @classmethod
    def decode(cls, value: Any, context: str) -> ImageCoverage:
        if value["kind"] != "dish":
            raise ValueError(f"{context}.kind must be dish")
        circle = value["circle"]
        return cls(circle["x"], circle["y"], circle["radius"], value["margin"])

    @property
    def reach(self) -> float:
        return self.radius * (1.0 + self.margin)

    def to_dict(self) -> dict[str, object]:
        return {
            "kind": "dish",
            "circle": {"x": self.x, "y": self.y, "radius": self.radius},
            "margin": self.margin,
        }


def decode_coverage(value: Any, context: str) -> ImageCoverage | None:
    return None if value is None else ImageCoverage.decode(value, context)


def validate_framing(
    area: ModelArea, coverages: Iterable[ImageCoverage | None], context: str
) -> None:
    if area == "image" and any(coverage is not None for coverage in coverages):
        raise ValueError(f"{context} frames an image to a dish under an image area")
