from __future__ import annotations

from types import SimpleNamespace

import pytest

from seedctl.detectors.ultralytics import hardware
from seedctl.detectors.ultralytics.hardware import (
    ThreadedPrefetchLoader,
    hardware_profile,
    mps_bf16_autocast_context,
    resolve_device_type,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("cpu", "cpu"),
        ("CPU", "cpu"),
        ("mps", "mps"),
        ("mps:0", "mps"),
        ("cuda", "cuda"),
        ("cuda:0", "cuda"),
        ("0", "cuda"),
        ("0,1", "cuda"),
    ],
)
def test_resolve_device_type_parses_explicit_devices(raw: str, expected: str) -> None:
    assert resolve_device_type(raw) == expected


def test_hardware_profile_configures_pure_mac_mps() -> None:
    small = hardware_profile("mps", tile_size=640)
    assert small.device_type == "mps"
    assert small.amp == "bf16"
    assert small.uses_mps_bf16_autocast is True
    assert small.channels_last is False
    assert small.workers == 0
    assert small.threaded_prefetch is True
    assert small.infer_batch == 16
    assert small.to_dict() == {
        "deviceType": "mps",
        "amp": "bf16",
        "channelsLast": False,
        "workers": 0,
        "threadedPrefetch": True,
        "inferBatch": 16,
        "vramBytes": None,
    }

    large = hardware_profile("mps", tile_size=2048)
    assert large.infer_batch == 4


def test_hardware_profile_configures_pure_nvidia_cuda_by_vram_and_bf16(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # High-VRAM Ampere/Ada/Hopper GPU (e.g. RTX 4090 / A100)
    monkeypatch.setattr(
        hardware, "_cuda_capabilities", lambda _dev: (True, 24 * 1024**3)
    )
    ada = hardware_profile("0", tile_size=640)
    assert ada.device_type == "cuda"
    assert ada.amp == "bf16"
    assert ada.uses_mps_bf16_autocast is False
    assert ada.channels_last is True
    assert ada.workers >= 1
    assert ada.threaded_prefetch is False
    assert ada.infer_batch == 32
    assert ada.vram_bytes == 24 * 1024**3

    # Entry-level Turing GPU without native BF16 (e.g. RTX 2060 8GB)
    monkeypatch.setattr(
        hardware, "_cuda_capabilities", lambda _dev: (False, 8 * 1024**3)
    )
    turing = hardware_profile("cuda:0", tile_size=640)
    assert turing.amp is True
    assert turing.channels_last is True
    assert turing.infer_batch == 16


def test_hardware_profile_configures_cpu_conservatively() -> None:
    cpu = hardware_profile("cpu", tile_size=640)
    assert cpu.device_type == "cpu"
    assert cpu.amp is False
    assert cpu.uses_mps_bf16_autocast is False
    assert cpu.channels_last is False
    assert cpu.workers == 0
    assert cpu.threaded_prefetch is False
    assert cpu.infer_batch == 4


def test_threaded_prefetch_loader_preserves_order_attributes_and_errors() -> None:
    class FakeLoader:
        batch_size = 16
        num_workers = 0

        def __init__(self, items: list[int], *, fail_at: int | None = None) -> None:
            self._items = items
            self._fail_at = fail_at

        def __len__(self) -> int:
            return len(self._items)

        def __iter__(self):
            for item in self._items:
                if self._fail_at is not None and item == self._fail_at:
                    raise RuntimeError("boom")
                yield item

    wrapped = ThreadedPrefetchLoader(FakeLoader([1, 2, 3, 4, 5]), max_prefetch=2)
    assert len(wrapped) == 5
    assert wrapped.batch_size == 16
    assert list(wrapped) == [1, 2, 3, 4, 5]

    # Early exit does not hang or busy-spin the producer thread.
    it = iter(wrapped)
    assert next(it) == 1
    it.close()

    failing = ThreadedPrefetchLoader(FakeLoader([1, 2, 3], fail_at=2), max_prefetch=2)
    with pytest.raises(RuntimeError, match="boom"):
        list(failing)


def test_mps_bf16_autocast_context_restores_ultralytics_helpers() -> None:
    pytest.importorskip("ultralytics")
    import torch
    import ultralytics.engine.trainer as trainer_module
    from ultralytics.utils import torch_utils

    trainer_any = SimpleNamespace(mod=trainer_module).mod
    original_utils = torch_utils.autocast
    original_trainer = trainer_any.autocast

    with mps_bf16_autocast_context(True):
        assert torch_utils.autocast is not original_utils
        assert trainer_any.autocast is torch_utils.autocast
        ctx = torch_utils.autocast(torch.bfloat16, device="mps")
        assert isinstance(ctx, torch.amp.autocast)

    assert torch_utils.autocast is original_utils
    assert trainer_any.autocast is original_trainer
