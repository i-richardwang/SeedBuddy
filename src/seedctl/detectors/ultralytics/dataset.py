from __future__ import annotations

import json
import os
import shutil
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, NotRequired, TypedDict

from seedctl.contracts.annotation import AnnotationInstance
from seedctl.contracts.coverage import MODEL_AREAS, ImageCoverage, ModelArea
from seedctl.corpus.geometry import require_image_dimensions
from seedctl.corpus.manifest import AnnotatedImage, verified_blob
from seedctl.image_geometry.window import PixelWindow, coverage_window
from seedctl.io.files import atomic_directory
from seedctl.io.image_io import CANONICAL_EXTENSION, image_shape


class DatasetSplitError(ValueError):
    pass


class YoloManifestImage(TypedDict):
    digest: str
    split: str
    image: str
    label: str
    instances: int
    coverage: NotRequired[dict[str, Any]]
    window: dict[str, int]


class YoloDatasetManifest(TypedDict):
    class_names: list[str]
    area: ModelArea
    images: list[YoloManifestImage]


@dataclass(frozen=True)
class DatasetImage:
    digest: str
    width: int
    height: int
    instances: tuple[AnnotationInstance, ...]
    file_path: Path
    split: Literal["train", "val"]
    coverage: ImageCoverage | None


def dataset_window(image: DatasetImage | AnnotatedImage) -> PixelWindow:
    return (
        coverage_window(image.coverage, image.width, image.height)
        if image.coverage is not None
        else PixelWindow.whole(image.width, image.height)
    )


def _label_rows(
    image: DatasetImage, window: PixelWindow, class_indices: dict[str, int]
) -> list[str]:
    rows = []
    for instance in image.instances:
        box = window.crop(instance.bbox)
        if box is None:
            continue
        center_x, center_y = box.center
        rows.append(
            f"{class_indices[instance.class_name]} "
            f"{center_x / window.width:.8f} "
            f"{center_y / window.height:.8f} "
            f"{box.width / window.width:.8f} "
            f"{box.height / window.height:.8f}"
        )
    return rows


def _link_or_copy(source: Path, destination: Path) -> None:
    try:
        os.link(source, destination)
    except OSError:  # Cross-device or filesystem without hard links.
        shutil.copy2(source, destination)


def export_dataset_images(
    images: Sequence[DatasetImage],
    class_names: Sequence[str],
    output_dir: str | Path,
    *,
    area: ModelArea,
    link_images: bool = False,
) -> YoloDatasetManifest:
    classes = tuple(class_names)
    class_indices = {name: index for index, name in enumerate(classes)}
    if area not in MODEL_AREAS:
        raise ValueError(f"Unknown inference area: {area!r}")
    if area == "image" and any(image.coverage for image in images):
        raise ValueError("Whole-image export cannot use dish coverage")

    if {image.split for image in images} != {"train", "val"}:
        raise DatasetSplitError("YOLO dataset requires both train and val images")
    manifest_images: list[YoloManifestImage] = []

    with atomic_directory(output_dir) as working:
        for image in sorted(images, key=lambda item: item.digest):
            split = image.split
            source = image.file_path
            require_image_dimensions(
                image_shape(source), image.width, image.height, image.digest
            )
            window = dataset_window(image)

            image_destination = (
                working / "images" / split / f"{image.digest}{CANONICAL_EXTENSION}"
            )
            label_destination = working / "labels" / split / f"{image.digest}.txt"
            image_destination.parent.mkdir(parents=True, exist_ok=True)
            label_destination.parent.mkdir(parents=True, exist_ok=True)
            if link_images:
                _link_or_copy(source, image_destination)
            else:
                shutil.copy2(source, image_destination)
            rows = _label_rows(image, window, class_indices)
            label_destination.write_text(
                "".join(f"{row}\n" for row in rows), encoding="utf-8"
            )

            entry = YoloManifestImage(
                digest=image.digest,
                split=split,
                image=image_destination.relative_to(working).as_posix(),
                label=label_destination.relative_to(working).as_posix(),
                instances=len(rows),
                window=window.to_dict(),
            )
            if image.coverage is not None:
                entry["coverage"] = image.coverage.to_dict()
            manifest_images.append(entry)

        manifest = YoloDatasetManifest(
            class_names=list(classes),
            area=area,
            images=manifest_images,
        )
        (working / "manifest.json").write_text(
            json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
        )
        names = "".join(f"  {index}: {name}\n" for index, name in enumerate(classes))
        (working / "dataset.yaml").write_text(
            f"train: images/train\nval: images/val\nnames:\n{names}", encoding="utf-8"
        )
    return manifest


def read_export(dataset: Path) -> YoloDatasetManifest:
    manifest: YoloDatasetManifest = json.loads(
        (dataset / "manifest.json").read_text("utf-8")
    )
    files = [dataset / "dataset.yaml"]
    files.extend(
        dataset / image[key]
        for image in manifest["images"]
        for key in ("image", "label")
    )
    for file in files:
        if not file.is_file():
            raise ValueError(f"Frozen dataset file is missing: {file}")
    return manifest


def export_yolo_dataset(
    annotated: Sequence[AnnotatedImage],
    class_names: Sequence[str],
    data_root: str | Path,
    output_dir: str | Path,
    *,
    area: ModelArea,
) -> YoloDatasetManifest:
    images = [
        DatasetImage(
            digest=image.digest,
            width=image.width,
            height=image.height,
            instances=image.annotation.instances,
            split=image.split,
            file_path=verified_blob(data_root, image.digest),
            coverage=image.coverage,
        )
        for image in annotated
    ]
    return export_dataset_images(
        images,
        class_names,
        output_dir,
        area=area,
    )


def prepare_yolo_dataset(
    annotated: Sequence[AnnotatedImage],
    class_names: Sequence[str],
    data_root: str | Path,
    output_dir: Path,
    *,
    area: ModelArea,
) -> Path:
    if (output_dir / "manifest.json").is_file():
        read_export(output_dir)
    else:
        export_yolo_dataset(annotated, class_names, data_root, output_dir, area=area)
    return output_dir / "dataset.yaml"
