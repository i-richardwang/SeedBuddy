"""Lazy-imported Ultralytics trainer and validator adapters for tiled stored-image datasets."""

from __future__ import annotations

from copy import copy
from pathlib import Path
from typing import Any, cast

import numpy as np
import torch
from ultralytics.models.yolo.detect.train import DetectionTrainer
from ultralytics.models.yolo.detect.val import DetectionValidator
from ultralytics.utils.torch_utils import unwrap_model

from seedctl.detectors.ultralytics.hardware import (
    HardwareProfile,
    ThreadedPrefetchLoader,
    mps_bf16_autocast_context,
)
from seedctl.detectors.ultralytics.image_loading import (
    DEFAULT_MAX_FRAME_CACHE_BYTES,
    StoredImageDataset,
    stored_dataset,
)
from seedctl.image_geometry.tiles import Tiling

FRAME_CACHE_DIRNAME = ".seedctl-frame-cache"


def _frame_cache_dir(img_path: Any, *, enabled: bool) -> Path | None:
    if not enabled or not isinstance(img_path, (str, Path)):
        return None
    path = Path(img_path)
    # Exported dataset layout is <dataset_root>/images/<split>.
    if len(path.parents) >= 2 and path.parent.name == "images":
        return path.parents[1] / FRAME_CACHE_DIRNAME
    return None


class StoredImageValidator(DetectionValidator):
    """Merge owned per-tile predictions and score each frame once all its tiles are processed."""

    _use_frame_cache: bool = False
    _datasets: list[StoredImageDataset] | None = None

    def __init__(
        self,
        *args,
        tiling: Tiling,
        max_cache_bytes: int = DEFAULT_MAX_FRAME_CACHE_BYTES,
        **kwargs,
    ) -> None:
        super().__init__(*args, **kwargs)
        self.tiling = tiling
        self._max_cache_bytes = max_cache_bytes
        self._reads: dict[str, list[dict[str, torch.Tensor]]] = {}
        self._use_frame_cache = True
        self._datasets = []

    def _close_datasets(self) -> None:
        loader = getattr(self, "dataloader", None)
        if loader is not None and hasattr(loader, "close"):
            loader.close()
        if self._datasets is None:
            return
        for dataset in self._datasets:
            dataset.close()
        self._datasets.clear()

    def __call__(self, trainer=None, model=None):
        try:
            return super().__call__(trainer=trainer, model=model)
        finally:
            if trainer is None:
                self._close_datasets()

    def build_dataset(self, img_path, mode="val", batch=None):
        dataset = stored_dataset(
            self.args,
            img_path,
            batch,
            self.data,
            tiling=self.tiling,
            mode=mode,
            stride=self.stride,
            max_cache_bytes=self._max_cache_bytes,
            frame_cache_dir=_frame_cache_dir(img_path, enabled=self._use_frame_cache),
        )
        if self._datasets is not None:
            self._datasets.append(dataset)
        return dataset

    def init_metrics(self, model) -> None:
        super().init_metrics(model)
        self._reads = {}

    def update_metrics(self, preds, batch) -> None:
        for index, pred in enumerate(preds):
            tile = batch["tile"][index]
            file = batch["im_file"][index]
            found = self.scale_preds(
                self._prepare_pred(pred), self._prepare_batch(index, batch)
            )
            origin = tile.window.x, tile.window.y
            boxes = found["bboxes"] + found["bboxes"].new_tensor(origin * 2)
            centres = (boxes[:, :2] + boxes[:, 2:]) / 2
            owned = tile.owns(centres[:, 0], centres[:, 1])
            reads = self._reads.setdefault(file, [])
            reads.append(
                {key: value[owned] for key, value in {**found, "bboxes": boxes}.items()}
            )
            if len(reads) == batch["tiles"][index]:
                self._score(file, self._reads.pop(file))

    def _score(self, file: str, reads: list[dict[str, torch.Tensor]]) -> None:
        self.seen += 1
        found = {key: torch.cat([read[key] for read in reads]) for key in reads[0]}
        classes, boxes = cast(Any, self.dataloader).dataset.truth[file]
        truth = {
            "cls": torch.as_tensor(classes, device=self.device),
            "bboxes": torch.as_tensor(boxes, device=self.device),
        }
        empty = found["cls"].shape[0] == 0
        self.metrics.update_stats(
            {
                **self._process_batch(found, truth),
                "target_cls": classes,
                "target_img": np.unique(classes),
                "conf": np.zeros(0) if empty else found["conf"].cpu().numpy(),
                "pred_cls": np.zeros(0) if empty else found["cls"].cpu().numpy(),
                "im_name": Path(file).name,
            }
        )
        if self.args.plots:
            self.confusion_matrix.process_batch(
                found, truth, conf=self.confusion_matrix_conf
            )

    def finalize_metrics(self) -> None:
        if self._reads:
            raise RuntimeError("Validation ended before every tile of a frame was read")
        super().finalize_metrics()


class StoredImageDetectionTrainer(DetectionTrainer):
    """Hardware-aware DetectionTrainer for Mac (MPS) and NVIDIA (CUDA) stored-image datasets."""

    _use_frame_cache: bool = False
    _patches_per_image: int | None = None
    _foreground_sampling: float = 0.0
    _rot90: bool = False
    _val_interval: int = 1
    _has_validated: bool = False
    _datasets: list[StoredImageDataset] | None = None

    def __init__(
        self,
        *args,
        tiling: Tiling,
        profile: HardwareProfile,
        patches_per_image: int | None = None,
        foreground_sampling: float = 0.0,
        rot90: bool = False,
        val_interval: int = 1,
        **kwargs,
    ) -> None:
        self.tiling = tiling
        self._patches_per_image = patches_per_image
        self._foreground_sampling = float(foreground_sampling)
        self._rot90 = bool(rot90)
        self._val_interval = max(1, int(val_interval))
        self._use_frame_cache = True
        self.profile = profile
        self._has_validated = False
        self._datasets = []
        super().__init__(*args, **kwargs)
        self._configure_hardware()

    def _configure_hardware(self) -> None:
        profile = self.profile
        amp_disabled = self.args.amp in {False, "fp32"}
        if profile.hardware.accelerator == "mps" and not amp_disabled:
            self.args.amp = profile.amp
        elif profile.hardware.accelerator == "cuda":
            if not amp_disabled and self.args.amp is True:
                self.args.amp = profile.amp
            if profile.channels_last:
                self.args.channels_last = True
            if self.args.workers > 0:
                self.args.workers = min(int(self.args.workers), profile.workers)

    def _use_mps_bf16(self) -> bool:
        return self.profile.uses_mps_bf16_autocast and self.args.amp == "bf16"

    def _close_datasets(self) -> None:
        for name in ("train_loader", "test_loader"):
            loader = getattr(self, name, None)
            if loader is not None and hasattr(loader, "close"):
                loader.close()
        if self._datasets is not None:
            for dataset in self._datasets:
                dataset.close()
            self._datasets.clear()
        validator = getattr(self, "validator", None)
        if isinstance(validator, StoredImageValidator):
            validator._close_datasets()

    def _do_train(self) -> None:
        try:
            with mps_bf16_autocast_context(self._use_mps_bf16()):
                super()._do_train()
        finally:
            self._close_datasets()

    def check_resume(self, overrides):
        super().check_resume(overrides)
        # Keep checkpoint hyperparameters; override only caller-supplied run paths on resume.
        for name in ("data", "project", "name", "save_dir", "exist_ok"):
            if name in overrides:
                setattr(self.args, name, overrides[name])

    def build_dataset(self, img_path, mode="train", batch=None):
        model: Any = unwrap_model(cast(Any, self.model))
        stride = max(int(model.stride.max()), 32)
        dataset = stored_dataset(
            self.args,
            img_path,
            batch,
            self.data,
            tiling=self.tiling,
            mode=mode,
            stride=stride,
            rect=mode == "val",
            max_cache_bytes=self.profile.frame_cache_bytes,
            frame_cache_dir=_frame_cache_dir(img_path, enabled=self._use_frame_cache),
            patches_per_image=self._patches_per_image,
            foreground_sampling=self._foreground_sampling,
            rot90=self._rot90,
        )
        if self._datasets is not None:
            self._datasets.append(dataset)
        return dataset

    def get_dataloader(self, dataset_path, batch_size=16, rank=0, mode="train"):
        if mode == "val":
            batch_size = self.profile.infer_batch
            if getattr(self, "_oom_retries", 0) > 0:
                batch_size = min(batch_size, self.train_loader.batch_size)
        loader = super().get_dataloader(dataset_path, batch_size, rank, mode)
        if (
            mode == "train"
            and self.profile.threaded_prefetch
            and getattr(loader, "num_workers", 0) == 0
        ):
            loader = ThreadedPrefetchLoader(loader, max_prefetch=3)
        if mode == "val" and self.validator is not None:
            # OOM recovery rebuilds the pipeline but retains the validator.
            self.validator.dataloader = loader
            self.validator.args.batch = loader.batch_size
        return loader

    def _should_validate(self) -> bool:
        if self._val_interval <= 1 or not self._has_validated:
            return True
        current_epoch = int(self.epoch) + 1
        total_epochs = int(self.args.epochs)
        tail = max(5, self._val_interval)
        stopper = getattr(self, "stopper", None)
        return (
            current_epoch == 1
            or current_epoch % self._val_interval == 0
            or current_epoch > total_epochs - tail
            or bool(stopper is not None and stopper.possible_stop)
        )

    def validate(self):
        if not self._should_validate():
            # Returning fitness=None prevents EarlyStopping, best.pt, and selectedEpoch from treating skipped epochs as best.
            return self.metrics, None
        metrics, fitness = super().validate()
        self._has_validated = True
        return metrics, fitness

    def get_validator(self):
        validator = StoredImageValidator(
            self.test_loader,
            save_dir=self.save_dir,
            args=copy(self.args),
            _callbacks=self.callbacks,
            max_cache_bytes=self.profile.frame_cache_bytes,
            tiling=self.tiling,
        )
        validator.args.batch = self.test_loader.batch_size
        return validator
