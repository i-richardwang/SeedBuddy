from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import numpy as np
from PIL import UnidentifiedImageError
from PIL.AvifImagePlugin import AvifImageFile
from PIL.Image import DecompressionBombError, Image

CANONICAL_EXTENSION = ".avif"


class InvalidImageError(ValueError):
    """Image bytes cannot be decoded as a valid image."""


@contextmanager
def _stored(path: str | Path) -> Iterator[Image]:
    source = Path(path)
    try:
        with AvifImageFile(source) as image:
            yield image
    except (SyntaxError, UnidentifiedImageError, DecompressionBombError) as error:
        raise InvalidImageError(f"Unable to read image: {source.name}") from error


def image_shape(path: str | Path) -> tuple[int, int]:
    """Return (height, width) from AVIF headers without decoding pixels."""
    with _stored(path) as image:
        return image.height, image.width


def read_image(path: str | Path) -> np.ndarray:
    """Decode a stored AVIF image as a contiguous OpenCV BGR array."""
    with _stored(path) as image:
        try:
            return np.ascontiguousarray(np.asarray(image.convert("RGB"))[..., ::-1])
        except (
            SyntaxError,
            UnidentifiedImageError,
            DecompressionBombError,
        ) as error:
            raise InvalidImageError(
                f"Unable to read image: {Path(path).name}"
            ) from error
