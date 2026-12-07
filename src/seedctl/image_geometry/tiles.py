from __future__ import annotations

import math
import random
from dataclasses import dataclass
from itertools import pairwise
from typing import Any

import cv2
import numpy as np

from seedctl.contracts.coverage import ImageCoverage
from seedctl.image_geometry.window import PixelWindow

# Minimum fractional overlap between adjacent tiles; objects up to this width fit whole.
TILE_OVERLAP = 0.25
# Dish radius multiplier used to prune corner tiles outside the dish circle.
DISH_TILE_MARGIN = 1.08


@dataclass(frozen=True)
class Tile:
    """Tile window and non-overlapping core; objects belong to the tile owning their center."""

    window: PixelWindow
    core: PixelWindow

    def owns(self, x: Any, y: Any) -> Any:
        return self.core.holds(x, y)

    def intersects_circle(self, cx: float, cy: float, radius: float) -> bool:
        nearest_x = min(max(cx, float(self.core.x)), float(self.core.right))
        nearest_y = min(max(cy, float(self.core.y)), float(self.core.bottom))
        return math.hypot(nearest_x - cx, nearest_y - cy) <= radius


def _spans(length: int, tile: int) -> list[tuple[int, int, int, int]]:
    """Return (origin, extent, core_origin, core_extent) spans with seams midway through each overlap."""
    if length <= tile:
        return [(0, length, 0, length)]
    count = math.ceil((length - tile) / (tile - math.ceil(tile * TILE_OVERLAP))) + 1
    origins = [round(index * (length - tile) / (count - 1)) for index in range(count)]
    seams = [
        0,
        *((left + right + tile) // 2 for left, right in pairwise(origins)),
        length,
    ]
    return [
        (origin, tile, start, end - start)
        for origin, (start, end) in zip(origins, pairwise(seams), strict=True)
    ]


@dataclass(frozen=True)
class Tiling:
    """Scale a frame's long edge to resolution and cover it with square tiles."""

    resolution: int
    tile: int

    @classmethod
    def reading(cls, resolution: int, tile: int | None) -> Tiling:
        return cls(resolution, resolution if tile is None else min(tile, resolution))

    def size(self, width: int, height: int) -> tuple[int, int]:
        ratio = self.resolution / max(width, height)
        return (
            min(math.ceil(width * ratio), self.resolution),
            min(math.ceil(height * ratio), self.resolution),
        )

    def scale(self, frame: np.ndarray) -> np.ndarray:
        height, width = frame.shape[:2]
        size = self.size(width, height)
        if size == (width, height):
            return frame
        return cv2.resize(frame, size, interpolation=cv2.INTER_LINEAR)

    def tiles(self, width: int, height: int) -> tuple[Tile, ...]:
        return tuple(
            Tile(
                PixelWindow(x, y, tile_width, tile_height),
                PixelWindow(core_x, core_y, core_width, core_height),
            )
            for y, tile_height, core_y, core_height in _spans(height, self.tile)
            for x, tile_width, core_x, core_width in _spans(width, self.tile)
        )

    def tiles_for_dish(
        self,
        width: int,
        height: int,
        coverage: ImageCoverage,
        window: PixelWindow,
    ) -> tuple[Tile, ...]:
        planned = self.tiles(width, height)
        if len(planned) <= 1:
            return planned
        scale_x, scale_y = width / window.width, height / window.height
        cx = (coverage.x - window.x) * scale_x
        cy = (coverage.y - window.y) * scale_y
        radius = coverage.radius * max(scale_x, scale_y) * DISH_TILE_MARGIN
        return tuple(tile for tile in planned if tile.intersects_circle(cx, cy, radius))

    def passes(self, width: int, height: int) -> int:
        return math.ceil(width / self.tile) * math.ceil(height / self.tile)

    def draw(self, width: int, height: int) -> PixelWindow:
        tile_width, tile_height = min(self.tile, width), min(self.tile, height)
        return PixelWindow(
            random.randint(0, width - tile_width),
            random.randint(0, height - tile_height),
            tile_width,
            tile_height,
        )
