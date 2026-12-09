import json
import pickle
import shutil
import subprocess
import sys
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
from conftest import PARAMETERS, SEED_CLASSES, encoded_image, write_blob

pytest.importorskip("ultralytics")

from ultralytics.cfg import get_cfg
from ultralytics.models.yolo.detect.train import DetectionTrainer

from seedctl.contracts.annotation import AnnotationInstance, BoundingBox
from seedctl.contracts.coverage import ImageCoverage
from seedctl.corpus.manifest import blob_path
from seedctl.detectors.ultralytics import image_loading
from seedctl.detectors.ultralytics.dataset import (
    DatasetImage,
    export_dataset_images,
    prepare_yolo_dataset,
)
from seedctl.detectors.ultralytics.hardware import hardware_profile
from seedctl.detectors.ultralytics.image_loading import (
    StoredImageDataset,
    rot90_boxes_xywh,
)
from seedctl.detectors.ultralytics.trainer import (
    StoredImageDetectionTrainer,
    StoredImageValidator,
)
from seedctl.detectors.ultralytics.training import (
    YoloTrainingInterruptedError,
    train_yolo_detector,
)
from seedctl.image_geometry.tiles import Tiling
from seedctl.io.files import file_digest


@pytest.mark.parametrize("actual_batch", [1, 2, 4])
def test_validation_uses_actual_per_device_batch(monkeypatch, actual_batch):
    calls = []

    def loader(self, path, batch_size, rank, mode):
        calls.append((batch_size, rank, mode))
        return SimpleNamespace(batch_size=batch_size)

    monkeypatch.setattr(DetectionTrainer, "get_dataloader", loader)
    trainer = object.__new__(StoredImageDetectionTrainer)

    trainer.profile = hardware_profile("mps", tile_size=800)
    trainer.train_loader = SimpleNamespace(batch_size=actual_batch)
    trainer.validator = None
    train = trainer.get_dataloader("train", batch_size=4, mode="train")
    val = trainer.get_dataloader("val", batch_size=8, mode="val")
    assert train.batch_size == 4
    assert val.batch_size == 16
    assert calls == [(4, 0, "train"), (16, 0, "val")]

    # OOM recovery must update both train_loader and any existing validator dataloader.
    trainer.validator = SimpleNamespace(dataloader=val, args=SimpleNamespace(batch=4))
    trainer._oom_retries = 1
    trainer.train_loader = SimpleNamespace(batch_size=1)
    reduced = trainer.get_dataloader("val", batch_size=2, mode="val")
    assert trainer.validator.dataloader is reduced
    assert trainer.validator.args.batch == 1
    assert reduced.batch_size == 1


def test_validator_creation_sets_the_same_final_evaluation_batch(tmp_path):
    trainer = object.__new__(StoredImageDetectionTrainer)
    trainer.tiling = Tiling(640, 640)
    trainer.profile = hardware_profile("cpu")
    trainer.test_loader = SimpleNamespace(batch_size=1)
    trainer.save_dir = tmp_path
    trainer.args = get_cfg()
    trainer.callbacks = {}
    validator = trainer.get_validator()
    assert validator.args.batch == 1
    assert isinstance(validator, StoredImageValidator)
    assert validator.tiling == trainer.tiling


COVERAGE = ImageCoverage(x=50.0, y=40.0, radius=30.0, margin=0.15)
FRAME = Tiling(70, 70)


def _coordinates(_path) -> np.ndarray:
    pixels = np.zeros((80, 100, 3), np.uint8)
    pixels[..., 0] = np.arange(100)
    pixels[..., 1] = np.arange(80)[:, None]
    return pixels


def _dataset(
    tmp_path: Path, coverage: ImageCoverage | None, tiling: Tiling, *, mode="val"
) -> StoredImageDataset:
    data_root = tmp_path / "data"
    box = AnnotationInstance("seed", SEED_CLASSES[0], BoundingBox(40, 30, 10, 10))
    images = []
    for variant, split in enumerate(("train", "train", "train", "val")):
        digest = write_blob(data_root, encoded_image(100, 80, variant))
        images.append(
            DatasetImage(
                digest, 100, 80, (box,), blob_path(data_root, digest), split, coverage
            )
        )
    output = tmp_path / "dataset"
    export_dataset_images(
        images,
        SEED_CLASSES,
        output,
        area="image" if coverage is None else "dish",
    )
    trainer = object.__new__(StoredImageDetectionTrainer)
    trainer.profile = hardware_profile("cpu")
    trainer.tiling = tiling
    trainer.args = get_cfg(overrides={"imgsz": tiling.tile})
    trainer.model = SimpleNamespace(stride=np.array([32]))
    trainer.data = {"names": dict(enumerate(SEED_CLASSES)), "channels": 3}
    dataset = trainer.build_dataset(str(output / "images" / mode), mode=mode, batch=1)
    assert isinstance(dataset, StoredImageDataset)
    return dataset


def test_detection_dataset_reads_a_image_as_inference_does(tmp_path, monkeypatch):
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    dataset = _dataset(tmp_path, None, Tiling(100, 100))

    [sample] = [dataset.get_image_and_label(index) for index in range(len(dataset))]

    assert np.array_equal(sample["img"], _coordinates(None))
    assert sample["ori_shape"] == (80, 100)
    assert sample["instances"].bboxes.tolist() == [
        pytest.approx([0.45, 0.4375, 0.1, 0.125])
    ]
    assert dataset.batch_shapes.tolist() == [[96, 128]]


def test_detection_dataset_reads_the_dish_frame_as_inference_does(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    dataset = _dataset(tmp_path, COVERAGE, FRAME)

    pixels = dataset.get_image_and_label(0)["img"]

    assert pixels.shape == (70, 70, 3)
    assert pixels[0, 0].tolist() == [15, 5, 0]
    assert pixels[-1, -1].tolist() == [84, 74, 0]
    assert dataset.batch_shapes.tolist() == [[96, 96]]


def test_validation_reads_every_tile_of_a_frame_with_the_objects_it_holds(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    dataset = _dataset(tmp_path, None, Tiling(100, 64))

    samples = [dataset.get_image_and_label(index) for index in range(len(dataset))]

    assert [sample["img"][0, 0].tolist() for sample in samples] == [
        [0, 0, 0],
        [36, 0, 0],
        [0, 16, 0],
        [36, 16, 0],
    ]
    assert {sample["img"].shape for sample in samples} == {(64, 64, 3)}
    assert {sample["tiles"] for sample in samples} == {4}
    assert len({sample["im_file"] for sample in samples}) == 1
    assert [(sample["instances"].bboxes[0] * 64).tolist() for sample in samples] == [
        pytest.approx([45, 35, 10, 10]),
        pytest.approx([9, 35, 10, 10]),
        pytest.approx([45, 19, 10, 10]),
        pytest.approx([9, 19, 10, 10]),
    ]
    classes, boxes = dataset.truth[samples[0]["im_file"]]
    assert classes.tolist() == [0.0]
    assert boxes.tolist() == [pytest.approx([40, 30, 50, 40])]


def test_training_draws_tiles_that_cover_each_frame_once(tmp_path, monkeypatch):
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    dataset = _dataset(tmp_path, None, Tiling(100, 64), mode="train")
    dataset.max_buffer_length = 2

    assert dataset.augment
    assert len(dataset) == 12
    assert len({id(label) for label in dataset.labels}) == 12
    for index in range(len(dataset)):
        sample = dataset.get_image_and_label(index)
        assert sample["img"].shape == (64, 64, 3)
        assert "tile" not in sample
        x, y, _ = map(int, sample["img"][0, 0])
        assert 0 <= x <= 36 and 0 <= y <= 16
        held = x <= 45 < x + 64 and y <= 35 < y + 64
        assert len(sample["cls"]) == held
        if held:
            centre = sample["instances"].bboxes[0, :2] * 64
            assert centre.tolist() == pytest.approx([45 - x, 35 - y])
    assert len(dataset.buffer) <= 2


def test_a_tile_clips_the_objects_that_cross_its_edge(tmp_path, monkeypatch):
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    dataset = _dataset(tmp_path, None, Tiling(100, 48))

    samples = [dataset.get_image_and_label(index) for index in range(len(dataset))]
    lower = next(
        sample for sample in samples if sample["img"][0, 0].tolist() == [26, 32, 0]
    )
    assert (lower["instances"].bboxes[0] * 48).tolist() == pytest.approx([19, 4, 10, 8])


def test_standalone_validation_reads_the_same_tiles_without_changing_global_loaders(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    training = _dataset(tmp_path, COVERAGE, FRAME)
    validator = StoredImageValidator(
        tiling=FRAME,
        args=get_cfg(overrides={"imgsz": 70}),
        max_cache_bytes=100,
        save_dir=tmp_path,
    )
    validator.stride = 32
    validator.data = {"names": dict(enumerate(SEED_CLASSES)), "channels": 3}
    validation = validator.build_dataset(
        str(tmp_path / "dataset" / "images" / "val"), batch=1
    )
    assert np.array_equal(
        validation.get_image_and_label(0)["img"],
        training.get_image_and_label(0)["img"],
    )
    assert (
        validation._frame_cache is not None
        and validation._frame_cache._max_bytes == 100
    )
    assert not list((tmp_path / "dataset/.seedctl-frame-cache").glob("*.npy"))
    # Stale .npy cache files must not override canonical pixels or crop windows.
    np.save(validation.npy_files[0], np.zeros((9, 13), dtype=np.uint8))
    validation._latest = None
    assert validation.get_image_and_label(0)["img"][0, 0].tolist() == [15, 5, 0]


def test_validation_scores_a_frame_once_from_what_each_tile_answers_for():
    import torch

    scored = []
    tiles = Tiling(100, 64).tiles(100, 64)
    validator: Any = object.__new__(StoredImageValidator)
    validator._reads = {}
    validator.seen = 0
    validator.device = "cpu"
    validator.args = SimpleNamespace(plots=False)
    validator.metrics = SimpleNamespace(update_stats=scored.append)
    validator.dataloader = SimpleNamespace(
        dataset=SimpleNamespace(
            truth={
                "frame.avif": (
                    np.array([0.0], np.float32),
                    np.array([[4, 4, 12, 12]], np.float32),
                )
            }
        )
    )
    validator._prepare_pred = lambda pred: pred
    validator._prepare_batch = lambda _index, _batch: None
    validator.scale_preds = lambda pred, _batch: pred
    validator._process_batch = lambda found, truth: {
        "found": found["bboxes"].tolist(),
        "truth": truth["bboxes"].tolist(),
    }

    def read() -> dict:
        return {
            "bboxes": torch.tensor([[4.0, 4.0, 12.0, 12.0], [50.0, 4.0, 58.0, 12.0]]),
            "conf": torch.tensor([0.9, 0.8]),
            "cls": torch.tensor([0.0, 1.0]),
        }

    for tile in tiles:
        assert not scored
        validator.update_metrics(
            [read()], {"tile": (tile,), "tiles": (2,), "im_file": ("frame.avif",)}
        )

    [stats] = scored
    assert validator.seen == 1
    assert stats["found"] == [[4.0, 4.0, 12.0, 12.0], [86.0, 4.0, 94.0, 12.0]]
    assert stats["truth"] == [[4.0, 4.0, 12.0, 12.0]]
    assert stats["conf"].tolist() == pytest.approx([0.9, 0.8])
    assert stats["im_name"] == "frame.avif"
    validator._reads["half.avif"] = [read()]
    with pytest.raises(RuntimeError, match="every tile"):
        validator.finalize_metrics()


@pytest.mark.parametrize("damage", ["image", "label", "extra", "corrupt", "labels"])
def test_frozen_dataset_never_silently_drops_or_adds_samples(tmp_path, damage):
    dataset = _dataset(tmp_path, None, Tiling(320, 320), mode="train")
    source = Path(dataset.im_files[0])
    root = source.parents[2]
    label = root / "labels/train" / source.with_suffix(".txt").name
    if damage == "image":
        source.unlink()
    elif damage == "label":
        label.unlink()
    elif damage == "extra":
        shutil.copy2(source, source.with_name("extra.avif"))
    elif damage == "corrupt":
        source.write_bytes(b"corrupt")
    else:
        label.write_text("")
    with pytest.raises(ValueError, match="[Ff]rozen"):
        StoredImageDataset(
            img_path=str(source.parent),
            data=dataset.data,
            hyp=get_cfg(),
            imgsz=320,
            batch_size=1,
            augment=False,
            tiling=Tiling(320, 320),
        )


def test_a_loader_process_started_afresh_reads_exported_images_the_same_way(tmp_path):
    handed = tmp_path / "dataset.pickle"
    handed.write_bytes(pickle.dumps(_dataset(tmp_path, COVERAGE, FRAME)))
    script = (
        "import pickle, sys\n"
        "dataset = pickle.load(open(sys.argv[1], 'rb'))\n"
        "print(dataset.get_image_and_label(0)['img'].shape)\n"
        "import ultralytics.data.base as loading\n"
        "import ultralytics.data.build as building\n"
        "print(loading.imread.__module__, building.YOLODataset.__module__)\n"
    )

    answer = subprocess.run(
        [sys.executable, "-c", script, str(handed)],
        capture_output=True,
        text=True,
        check=True,
    )

    assert answer.stdout.splitlines() == [
        "(70, 70, 3)",
        "ultralytics.utils.patches ultralytics.data.dataset",
    ]


def test_real_checkpoint_resumes_in_a_relocated_run_with_its_frozen_export(
    tmp_path, monkeypatch
):
    import torch
    from test_yolo import _annotated_blobs
    from ultralytics import YOLO
    from ultralytics.utils.patches import torch_load

    from seedctl.detectors.ultralytics.dataset import export_yolo_dataset

    data = tmp_path / "sources"
    images = _annotated_blobs(data, 4, ("train", "train", "val", "val"))
    exported = tmp_path / "dataset"
    export_yolo_dataset(images, SEED_CLASSES, data, exported, area="image")
    model = tmp_path / "base.pt"
    YOLO("yolo26n.yaml").save(model)
    parameters = {
        **PARAMETERS,
        "epochs": 2,
        "imgsz": 64,
        "batch": 2,
        "workers": 0,
        "plots": False,
        "amp": False,
    }
    train = partial(
        train_yolo_detector,
        parameters=parameters,
        model=model,
        model_digest=file_digest(model),
        runtime_version="8.4.131",
        device="cpu",
    )
    original = tmp_path / "original"

    def interrupt(report):
        if report.epoch == 1:
            raise YoloTrainingInterruptedError("pause")

    with pytest.raises(YoloTrainingInterruptedError, match="pause"):
        train(
            exported / "dataset.yaml",
            original,
            resume_required=False,
            on_epoch=interrupt,
        )
    relocated = tmp_path / "relocated"
    shutil.move(original, relocated)
    checkpoint = relocated / "weights/last.pt"
    state = torch_load(checkpoint, map_location="cpu")
    assert state["epoch"] == 0 and state["optimizer"] is not None
    frozen = file_digest(checkpoint)
    shutil.rmtree(data)
    dataset = prepare_yolo_dataset(images, SEED_CLASSES, data, exported, area="image")
    moved_dataset = tmp_path / "frozen-dataset"
    shutil.move(dataset.parent, moved_dataset)
    dataset = moved_dataset / "dataset.yaml"
    epochs = []
    executed = []
    restored = []
    resume = StoredImageDetectionTrainer.resume_training

    def restore(trainer, checkpoint):
        resume(trainer, checkpoint)
        assert trainer.start_epoch == 1
        torch.testing.assert_close(
            trainer.optimizer.state_dict()["state"],
            state["optimizer"]["state"],
            check_dtype=False,
            rtol=0,
            atol=0,
        )
        restored.append(True)
        trainer.add_callback(
            "on_train_epoch_start", lambda current: executed.append(current.epoch + 1)
        )

    monkeypatch.setattr(StoredImageDetectionTrainer, "resume_training", restore)

    def started():
        assert file_digest(checkpoint) == frozen

    result = train(
        dataset,
        relocated,
        resume_required=True,
        on_training_start=started,
        on_epoch=lambda report: epochs.append(report.epoch),
    )
    assert epochs == [1, 2]
    assert executed == [2] and restored == [True]
    assert result.best_weights == relocated / "weights/best.pt"
    execution = json.loads((relocated / "execution.json").read_text())
    assert execution["parameters"]["data"] == str(dataset)
    assert execution["parameters"]["save_dir"] == str(relocated)
    assert result.summary.is_file()


def test_rot90_boxes_xywh_matches_numpy_rot90_for_all_quarter_turns() -> None:
    box = np.array([[0.7, 0.25, 0.2, 0.1]], dtype=np.float32)
    assert np.array_equal(rot90_boxes_xywh(box, 0), box)
    for k in (1, 2, 3):
        canvas = np.zeros((100, 100), dtype=np.uint8)
        canvas[20:30, 60:80] = 255
        rotated = np.rot90(canvas, k)
        ys, xs = np.nonzero(rotated)
        expected = [
            (xs.min() + xs.max() + 1) / 200.0,
            (ys.min() + ys.max() + 1) / 200.0,
            (xs.max() - xs.min() + 1) / 100.0,
            (ys.max() - ys.min() + 1) / 100.0,
        ]
        assert rot90_boxes_xywh(box, k)[0].tolist() == pytest.approx(
            expected, abs=0.015
        )


def test_foreground_guided_sampling_and_patches_per_image_focus_on_seeds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(image_loading, "read_image", _coordinates)
    data_root = tmp_path / "data"
    # Place a single object near the bottom-right corner of a 200x200 frame.
    box = AnnotationInstance("seed", SEED_CLASSES[0], BoundingBox(160, 160, 10, 10))
    images = []
    for variant, split in enumerate(("train", "train", "val")):
        digest = write_blob(data_root, encoded_image(200, 200, variant))
        images.append(
            DatasetImage(
                digest, 200, 200, (box,), blob_path(data_root, digest), split, None
            )
        )
    output = tmp_path / "dataset"
    export_dataset_images(images, SEED_CLASSES, output, area="image")
    dataset = StoredImageDataset(
        img_path=str(output / "images/train"),
        imgsz=64,
        batch_size=2,
        augment=True,
        hyp=get_cfg(overrides={"imgsz": 64}),
        data={"names": dict(enumerate(SEED_CLASSES)), "channels": 3},
        tiling=Tiling(200, 64),
        patches_per_image=3,
        foreground_sampling=1.0,
        rot90=True,
    )
    # 2 train images x 3 patches_per_image instead of 2 x (4x4=16) blind grid passes.
    assert len(dataset) == 6
    for idx in range(len(dataset)):
        sample = dataset.get_image_and_label(idx)
        assert sample["img"].shape == (64, 64, 3)
        assert len(sample["cls"]) == 1


def test_validated_mmap_frame_cache_writes_once_and_reuses_memmap(
    tmp_path: Path,
) -> None:
    data_root = tmp_path / "data"
    box = AnnotationInstance("seed", SEED_CLASSES[0], BoundingBox(20, 20, 10, 10))
    images = [
        DatasetImage(
            digest := write_blob(data_root, encoded_image(100, 80, idx)),
            100,
            80,
            (box,),
            blob_path(data_root, digest),
            split,
            None,
        )
        for idx, split in enumerate(("train", "val"))
    ]
    output = tmp_path / "dataset"
    export_dataset_images(images, SEED_CLASSES, output, area="image")
    cache_dir = output / ".seedctl-frame-cache"
    dataset = StoredImageDataset(
        img_path=str(output / "images/val"),
        imgsz=64,
        batch_size=1,
        augment=False,
        hyp=get_cfg(overrides={"imgsz": 64}),
        data={"names": dict(enumerate(SEED_CLASSES)), "channels": 3},
        tiling=Tiling(100, 64),
        frame_cache_dir=cache_dir,
    )
    first = dataset.get_image_and_label(0)["img"]
    cached_files = list(cache_dir.glob("*.npy"))
    assert len(cached_files) == 1
    assert dataset._frame_cache is not None
    mapped = dataset._frame_cache._mmaps[dataset.im_files[0]]
    assert isinstance(mapped, np.memmap)
    assert first.base is None
    # Pickling drops live mmap handles cleanly for CUDA multi-worker DataLoaders.
    restored = pickle.loads(pickle.dumps(dataset))
    assert restored._frame_cache is not None
    assert restored._frame_cache._mmaps == {}
    second = restored.get_image_and_label(0)["img"]
    assert np.array_equal(first, second)
    # Closing releases underlying mmap handles immediately (required for Windows file moves/deletes).
    restored_mapped: Any = restored._frame_cache._mmaps[restored.im_files[0]]
    mapped_any: Any = mapped
    dataset.close()
    restored.close()
    assert mapped_any._mmap is not None and mapped_any._mmap.closed
    assert restored_mapped._mmap is not None and restored_mapped._mmap.closed
    assert dataset._frame_cache._mmaps == {}
    assert np.array_equal(first, second)


def test_trainer_hardware_configuration_and_val_interval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import torch

    from seedctl.detectors.ultralytics import hardware

    # Pure Mac (MPS) enables bf16 autocast and threaded prefetch.
    mac_trainer: Any = object.__new__(StoredImageDetectionTrainer)
    mac_trainer.tiling = Tiling(4608, 640)
    mac_trainer.device = torch.device("mps")
    mac_trainer.args = get_cfg(overrides={"amp": True, "workers": 0})
    mac_trainer.profile = hardware_profile("mps")
    mac_trainer._configure_hardware()
    assert mac_trainer.args.amp == "bf16"
    assert mac_trainer._use_mps_bf16() is True
    assert mac_trainer.profile.threaded_prefetch is True

    # Pure NVIDIA (CUDA) enables Tensor Core bf16/fp16, channels_last, and multi-workers.
    monkeypatch.setattr(
        hardware,
        "detect_worker_hardware",
        lambda _dev: hardware.WorkerHardware("cuda", "Ada", 24 * 1024**3, "bf16"),
    )
    cuda_trainer: Any = object.__new__(StoredImageDetectionTrainer)
    cuda_trainer.tiling = Tiling(4608, 640)
    cuda_trainer.device = torch.device("cuda")
    cuda_trainer.args = get_cfg(overrides={"amp": True, "workers": 8})
    cuda_trainer.profile = hardware_profile("cuda")
    cuda_trainer._configure_hardware()
    assert cuda_trainer.args.amp == "bf16"
    assert cuda_trainer.args.channels_last is True
    assert cuda_trainer._use_mps_bf16() is False
    assert cuda_trainer.profile.threaded_prefetch is False

    # val_interval skips intermediate epochs returning fitness=None so best.pt is never overwritten.
    calls: list[int] = []
    monkeypatch.setattr(
        DetectionTrainer,
        "validate",
        lambda self: (calls.append(self.epoch + 1), ({"val/box_loss": 1.0}, 0.5))[1],
    )
    val_trainer: Any = object.__new__(StoredImageDetectionTrainer)
    val_trainer._val_interval = 3
    val_trainer.args = SimpleNamespace(epochs=10)
    val_trainer.metrics = {"val/box_loss": 1.0}
    val_trainer.stopper = SimpleNamespace(possible_stop=False)
    fitnesses: list[float | None] = []
    for ep in range(10):
        val_trainer.epoch = ep
        _, fitness = val_trainer.validate()
        fitnesses.append(fitness)
    # Epochs 1 (first), 3 (interval), 6..10 (tail max(5, 3) = last 5 epochs)
    assert calls == [1, 3, 6, 7, 8, 9, 10]
    assert fitnesses[1] is None and fitnesses[3] is None and fitnesses[4] is None
    assert fitnesses[0] == 0.5 and fitnesses[2] == 0.5

    # Early-stopping boundary forces validation even on an off-interval epoch.
    val_trainer.epoch = 3  # epoch 4 (normally skipped)
    val_trainer.stopper = SimpleNamespace(possible_stop=True)
    _, forced_fitness = val_trainer.validate()
    assert forced_fitness == 0.5 and calls[-1] == 4

    # Resumed trainer validates immediately on its first resumed epoch regardless of interval.
    resumed: Any = object.__new__(StoredImageDetectionTrainer)
    resumed._val_interval = 3
    resumed.args = SimpleNamespace(epochs=10)
    resumed.epoch = 1  # epoch 2 (normally skipped, but first epoch after resume)
    _, resumed_fitness = resumed.validate()
    assert resumed_fitness == 0.5 and calls[-1] == 2


def test_validation_prunes_dish_corners_and_completes_each_frame(tmp_path):
    tiling = Tiling(256, 32)
    dataset = _dataset(tmp_path, COVERAGE, tiling)
    file = dataset.im_files[0]
    window = dataset._windows[file]
    expected = tiling.tiles_for_dish(256, 256, COVERAGE, window)
    assert 0 < len(expected) < len(tiling.tiles(256, 256))
    assert {row["tile"] for row in dataset.labels} == set(expected)
    assert all(row["tiles"] == len(expected) for row in dataset.labels)


def test_cache_budget_counts_headers_and_entries_from_other_loaders(tmp_path):
    from seedctl.detectors.ultralytics.image_loading import _MmapFrameCache

    def make_frame():
        return np.zeros((4, 4, 3), dtype=np.uint8)

    first = _MmapFrameCache(tmp_path, 400)
    second = _MmapFrameCache(tmp_path, 400)
    try:
        for cache, file in [(first, "a"), (second, "b"), (first, "c")]:
            assert np.array_equal(cache.load(file, file, make_frame), make_frame())
        entries = list(tmp_path.glob("*.npy"))
        assert len(entries) == 2
        assert sum(f.stat().st_size for f in entries) <= 400
    finally:
        first.close()
        second.close()
