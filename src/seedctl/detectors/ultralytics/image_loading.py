"""Lazy-imported YOLODataset subclass reading canonical stored images through frozen windows."""

from __future__ import annotations

import hashlib
import mmap
import random
from collections.abc import Callable
from copy import copy, deepcopy
from functools import cached_property
from pathlib import Path
from typing import Any

import numpy as np
from filelock import FileLock
from ultralytics.data.dataset import YOLODataset
from ultralytics.utils import colorstr

from seedctl.contracts.coverage import ImageCoverage
from seedctl.detectors.ultralytics.dataset import read_export
from seedctl.image_geometry.tiles import Tiling
from seedctl.image_geometry.window import PixelWindow
from seedctl.io.image_io import read_image

DEFAULT_MAX_FRAME_CACHE_BYTES = 12 * 1024**3  # 12 GiB cap for mmap frame cache


def rot90_boxes_xywh(boxes: np.ndarray, k: int) -> np.ndarray:
    """Transform normalized xywh boxes to match np.rot90(img, k) (CCW k*90 deg)."""
    steps = k % 4
    if steps == 0 or len(boxes) == 0:
        return boxes
    cx, cy, bw, bh = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    if steps == 1:
        return np.stack((cy, 1.0 - cx, bh, bw), axis=1).astype(np.float32)
    if steps == 2:
        return np.stack((1.0 - cx, 1.0 - cy, bw, bh), axis=1).astype(np.float32)
    return np.stack((1.0 - cy, cx, bh, bw), axis=1).astype(np.float32)


def _close_memmap(array: np.ndarray) -> None:
    """Close the underlying mmap file handle so Windows releases directory/file locks immediately."""
    seen: set[int] = set()
    current: Any = array
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        mapping = getattr(current, "_mmap", None)
        if isinstance(mapping, mmap.mmap):
            if not mapping.closed:
                mapping.close()
            return
        if isinstance(current, mmap.mmap):
            if not current.closed:
                current.close()
            return
        current = getattr(current, "base", None)


class _MmapFrameCache:
    """Content-keyed read-only .npy memory-map cache bounded by total disk bytes."""

    def __init__(self, directory: Path, max_bytes: int) -> None:
        self._directory = directory
        self._max_bytes = max_bytes
        self._mmaps: dict[str, np.ndarray] = {}
        self._budget_exceeded = False

    def __getstate__(self) -> dict[str, Any]:
        # Drop live memory maps when pickling across CUDA DataLoader workers.
        return {
            "_directory": self._directory,
            "_max_bytes": self._max_bytes,
            "_mmaps": {},
            "_budget_exceeded": False,
        }

    def close(self) -> None:
        for array in self._mmaps.values():
            _close_memmap(array)
        self._mmaps.clear()

    def _entry_path(self, identity: str) -> Path:
        digest = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]
        return self._directory / f"{digest}.npy"

    def _open_mapped(self, file: str, cache_path: Path) -> np.ndarray | None:
        try:
            mapped = np.load(cache_path, mmap_mode="r")
        except Exception:  # noqa: BLE001 - corrupt or locked entry falls through safely
            return None
        self._mmaps[file] = mapped
        return mapped

    def load(
        self, file: str, identity: str, build: Callable[[], np.ndarray]
    ) -> np.ndarray | None:
        mapped = self._mmaps.get(file)
        if mapped is not None:
            return mapped

        cache_path = self._entry_path(identity)
        if cache_path.is_file():
            mapped = self._open_mapped(file, cache_path)
            if mapped is not None:
                return mapped

        if self._budget_exceeded:
            return None

        pixels = np.ascontiguousarray(build())
        try:
            self._directory.mkdir(parents=True, exist_ok=True)
            # All loader processes and validation passes share this directory and its limit.
            with FileLock(self._directory / "frames.lock"):
                if cache_path.exists():
                    mapped = self._open_mapped(file, cache_path)
                    if mapped is not None:
                        return mapped
                    cache_path.unlink()
                used = sum(
                    entry.stat().st_size for entry in self._directory.glob("*.npy")
                )
                staging = self._directory / "frame.partial"
                try:
                    with staging.open("wb") as stream:
                        header = np.lib.format.header_data_from_array_1_0(pixels)
                        np.lib.format.write_array_header_1_0(stream, header)
                        if used + stream.tell() + pixels.nbytes > self._max_bytes:
                            self._budget_exceeded = True
                            return pixels
                        pixels.tofile(stream)
                    staging.replace(cache_path)
                finally:
                    staging.unlink(missing_ok=True)
                mapped = self._open_mapped(file, cache_path)
                return mapped if mapped is not None else pixels
        except OSError:
            self._budget_exceeded = True
            return pixels


class StoredImageDataset(YOLODataset):
    """Tile-based YOLODataset reading frozen dish windows with mmap caching and guided sampling."""

    def __init__(
        self,
        *args,
        tiling: Tiling,
        frame_cache_dir: Path | None = None,
        patches_per_image: int | None = None,
        foreground_sampling: float = 0.0,
        rot90: bool = False,
        max_cache_bytes: int = DEFAULT_MAX_FRAME_CACHE_BYTES,
        **kwargs,
    ) -> None:
        self.tiling = tiling
        self._frame_cache = (
            _MmapFrameCache(Path(frame_cache_dir), max_cache_bytes)
            if frame_cache_dir is not None
            else None
        )
        self._patches_per_image = patches_per_image
        self._foreground_sampling = float(foreground_sampling)
        self._rot90 = bool(rot90)
        self._latest: tuple[str, np.ndarray] | None = None
        super().__init__(*args, **kwargs)

    def __getstate__(self) -> dict[str, Any]:
        state = self.__dict__.copy()
        state["_latest"] = None
        return state

    def close(self) -> None:
        if self._frame_cache is not None:
            self._frame_cache.close()
        self._latest = None

    def get_labels(self) -> list[dict]:
        first = Path(self.im_files[0])
        root, split = first.parents[2], first.parent.name
        manifest = read_export(root)
        expected = {
            str(root / image["image"]): image
            for image in manifest["images"]
            if image["split"] == split
        }
        if set(self.im_files) != set(expected):
            raise ValueError("Dataset images differ from the frozen split")
        labels = super().get_labels()
        if {label["im_file"] for label in labels} != set(expected):
            raise ValueError("Dataset loader discarded frozen samples")
        self._windows = {
            file: PixelWindow(**image["window"]) for file, image in expected.items()
        }
        self._coverages = {
            file: ImageCoverage.from_document(image["coverage"], file)
            for file, image in expected.items()
            if "coverage" in image
        }
        samples = []
        for label in labels:
            file = label["im_file"]
            if len(label["cls"]) != expected[file]["instances"]:
                raise ValueError(
                    f"Dataset labels differ from the frozen sample: {file}"
                )
            samples += [{**label, **read} for read in self._reads(file)]
        self.im_files = [sample["im_file"] for sample in samples]
        return samples

    def _reads(self, file: str) -> list[dict[str, Any]]:
        width, height = self._size(file)
        if self.augment:
            drawn = (min(self.tiling.tile, height), min(self.tiling.tile, width))
            grid_passes = self.tiling.passes(width, height)
            passes = (
                self._patches_per_image
                if self._patches_per_image is not None and grid_passes > 1
                else grid_passes
            )
            return [{"shape": drawn}] * passes
        coverage = self._coverages.get(file)
        tiles = (
            (
                self.tiling.tiles_for_dish(width, height, coverage, self._windows[file])
                or self.tiling.tiles(width, height)
            )
            if coverage is not None
            else self.tiling.tiles(width, height)
        )
        return [
            {
                "shape": (tile.window.height, tile.window.width),
                "tile": tile,
                "tiles": len(tiles),
            }
            for tile in tiles
        ]

    def set_rectangle(self) -> None:
        """Sort batch shapes stably so a frame's tiles stay contiguous for caching."""
        batch = np.floor(np.arange(self.ni) / self.batch_size).astype(int)
        shapes = np.array([label.pop("shape") for label in self.labels])
        ratios = shapes[:, 0] / shapes[:, 1]
        order = ratios.argsort(kind="stable")
        self.im_files = [self.im_files[index] for index in order]
        self.labels = [self.labels[index] for index in order]
        ratios = ratios[order]
        batch_shapes = [[1.0, 1.0]] * (batch[-1] + 1)
        for index in range(len(batch_shapes)):
            lowest, highest = ratios[batch == index].min(), ratios[batch == index].max()
            if highest < 1:
                batch_shapes[index] = [highest, 1.0]
            elif lowest > 1:
                batch_shapes[index] = [1.0, 1 / lowest]
        self.batch_shapes = (
            np.ceil(
                np.array(batch_shapes) * self.imgsz / self.stride + self.pad
            ).astype(int)
            * self.stride
        )
        self.batch = batch

    def _size(self, file: str) -> tuple[int, int]:
        window = self._windows[file]
        return self.tiling.size(window.width, window.height)

    def _frame_identity(self, file: str) -> str | None:
        source = Path(file)
        try:
            stat = source.stat()
        except OSError:
            return None
        window = self._windows[file]
        return (
            f"{source.resolve()}|{stat.st_size}|{stat.st_mtime_ns}|"
            f"{window.x},{window.y},{window.width},{window.height}|"
            f"{self.tiling.resolution}"
        )

    def _decode_frame(self, file: str) -> np.ndarray:
        return self.tiling.scale(self._windows[file].of(read_image(file)))

    def _frame(self, file: str) -> np.ndarray:
        if self._frame_cache is not None:
            identity = self._frame_identity(file)
            if identity is not None:
                cached = self._frame_cache.load(
                    file, identity, lambda: self._decode_frame(file)
                )
                if cached is not None:
                    return cached
        if self._latest is None or self._latest[0] != file:
            self._latest = (file, self._decode_frame(file))
        return self._latest[1]

    def _draw_training_window(
        self,
        width: int,
        height: int,
        corners: np.ndarray,
        classes: np.ndarray,
    ) -> PixelWindow:
        tile_w, tile_h = min(self.tiling.tile, width), min(self.tiling.tile, height)
        if (
            self._foreground_sampling > 0.0
            and (tile_w < width or tile_h < height)
            and len(corners) > 0
            and random.random() < self._foreground_sampling
        ):
            # Half class-balanced across present classes to boost minority states; half uniform.
            if len(classes) == len(corners) and random.random() < 0.5:
                present = np.unique(classes[:, 0])
                chosen_cls = float(random.choice(present.tolist()))
                indices = np.nonzero(classes[:, 0] == chosen_cls)[0]
                anchor_idx = int(random.choice(indices.tolist()))
            else:
                anchor_idx = random.randrange(len(corners))
            box = corners[anchor_idx]
            ax = float((box[0] + box[2]) * 0.5)
            ay = float((box[1] + box[3]) * 0.5)
            margin_x = min(48, tile_w // 6)
            margin_y = min(48, tile_h // 6)
            ox = random.uniform(margin_x, max(margin_x, tile_w - margin_x))
            oy = random.uniform(margin_y, max(margin_y, tile_h - margin_y))
            x0 = round(min(max(ax - ox, 0.0), float(width - tile_w)))
            y0 = round(min(max(ay - oy, 0.0), float(height - tile_h)))
            return PixelWindow(x0, y0, tile_w, tile_h)
        return self.tiling.draw(width, height)

    @cached_property
    def truth(self) -> dict[str, tuple[np.ndarray, np.ndarray]]:
        return {
            label["im_file"]: (
                label["cls"][:, 0],
                _corners(label["bboxes"], *self._size(label["im_file"])),
            )
            for label in self.labels
        }

    def get_image_and_label(self, index: int) -> dict[str, Any]:
        label = deepcopy(self.labels[index])
        label.pop("shape", None)
        frame = self._frame(label["im_file"])
        height, width = frame.shape[:2]
        corners = _corners(label["bboxes"], width, height)
        window = (
            self._draw_training_window(width, height, corners, label["cls"])
            if self.augment
            else label["tile"].window
        )
        # Keep boxes whose center falls inside the tile, clipped to tile bounds.
        if len(corners):
            centres = (corners[:, :2] + corners[:, 2:]) / 2
            held = window.holds(centres[:, 0], centres[:, 1])
            boxes = corners[held] - np.array(
                [window.x, window.y, window.x, window.y], dtype=np.float32
            )
            boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, window.width) / window.width
            boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, window.height) / window.height
            xywh = np.concatenate(
                ((boxes[:, :2] + boxes[:, 2:]) / 2, boxes[:, 2:] - boxes[:, :2]), axis=1
            ).astype(np.float32)
            cls = label["cls"][held]
        else:
            xywh = np.zeros((0, 4), dtype=np.float32)
            cls = np.zeros((0, 1), dtype=np.float32)

        # Always copy out of mmap-backed frames so closing cache handles cannot invalidate samples.
        patch = np.array(window.of(frame), copy=True, order="C")
        if self._rot90 and self.augment and window.width == window.height:
            steps = random.randint(0, 3)
            if steps:
                patch = np.ascontiguousarray(np.rot90(patch, steps))
                xywh = rot90_boxes_xywh(xywh, steps)

        label["bboxes"] = xywh
        label["cls"] = cls
        label["img"] = patch
        label["ori_shape"] = label["resized_shape"] = (window.height, window.width)
        label["ratio_pad"] = (1.0, 1.0)
        if self.rect:
            label["rect_shape"] = self.batch_shapes[self.batch[index]]
        if self.augment:
            self.buffer.append(index)
            if 1 < len(self.buffer) >= self.max_buffer_length:
                self.buffer.pop(0)
        return self.update_labels_info(label)


def _corners(boxes: np.ndarray, width: int, height: int) -> np.ndarray:
    """Convert normalized xywh boxes to pixel xyxy corners."""
    if len(boxes) == 0:
        return np.zeros((0, 4), dtype=np.float32)
    centre, size = boxes[:, :2], boxes[:, 2:]
    return np.concatenate((centre - size / 2, centre + size / 2), axis=1) * np.array(
        [width, height, width, height], dtype=np.float32
    )


def stored_dataset(
    args,
    img_path,
    batch,
    data,
    *,
    tiling: Tiling,
    mode,
    stride,
    rect=False,
    frame_cache_dir: Path | None = None,
    patches_per_image: int | None = None,
    foreground_sampling: float = 0.0,
    rot90: bool = False,
    max_cache_bytes: int = DEFAULT_MAX_FRAME_CACHE_BYTES,
):
    return StoredImageDataset(
        img_path=img_path,
        imgsz=args.imgsz,
        batch_size=batch,
        augment=mode == "train",
        hyp=copy(args),
        rect=args.rect or rect,
        cache=False,
        single_cls=args.single_cls or False,
        stride=stride,
        pad=0.0 if mode == "train" else 0.5,
        prefix=colorstr(f"{mode}: "),
        task="detect",
        classes=args.classes,
        data=data,
        fraction=1.0,
        tiling=tiling,
        frame_cache_dir=frame_cache_dir,
        patches_per_image=patches_per_image,
        foreground_sampling=foreground_sampling,
        rot90=rot90,
        max_cache_bytes=max_cache_bytes,
    )
