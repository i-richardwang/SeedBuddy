"""Hardware-aware training and inference execution policies for Mac (MPS), NVIDIA (CUDA), and CPU."""

from __future__ import annotations

import os
import platform
import queue
import subprocess
import threading
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Literal

import psutil

DeviceType = Literal["cuda", "mps", "cpu"]

_PREFETCH_POLL_SECONDS = 0.05
GIB = 1024**3
MIB = 1024**2


@dataclass(frozen=True)
class WorkerHardware:
    accelerator: DeviceType
    device_name: str
    memory_bytes: int | None
    precision: Literal["bf16", "fp16", "fp32"] | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "accelerator": self.accelerator,
            "deviceName": self.device_name,
            "memoryBytes": self.memory_bytes,
            "precision": self.precision,
        }


@dataclass(frozen=True)
class HardwareProfile:
    """Device-specific execution policy derived from the active accelerator."""

    hardware: WorkerHardware
    amp: bool | Literal["bf16"]
    channels_last: bool
    workers: int
    threaded_prefetch: bool
    infer_batch: int
    train_batch: int
    frame_cache_bytes: int

    @property
    def uses_mps_bf16_autocast(self) -> bool:
        return self.hardware.accelerator == "mps" and self.amp == "bf16"

    def to_dict(self) -> dict[str, Any]:
        return {
            **self.hardware.to_dict(),
            "amp": self.amp,
            "channelsLast": self.channels_last,
            "workers": self.workers,
            "threadedPrefetch": self.threaded_prefetch,
            "inferBatch": self.infer_batch,
            "trainBatch": self.train_batch,
            "frameCacheBytes": self.frame_cache_bytes,
        }


def resolve_device_type(device: str | None) -> DeviceType:
    """Resolve an explicit or auto-detected Ultralytics device string to cuda/mps/cpu."""
    if device is not None:
        normalized = str(device).strip().lower()
        if normalized == "cpu":
            return "cpu"
        if normalized == "mps" or normalized.startswith("mps:"):
            return "mps"
        if normalized:
            # Ultralytics accepts "0", "0,1", "cuda", "cuda:0" for CUDA devices.
            return "cuda"
    try:
        import torch
    except ImportError:
        return "cpu"
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def _cpu_name(fallback: str) -> str:
    if platform.system() == "Darwin":
        try:
            name = subprocess.check_output(
                ["sysctl", "-n", "machdep.cpu.brand_string"], text=True, timeout=2
            ).strip()
            if name:
                return name[:160]
        except (OSError, subprocess.SubprocessError):
            pass
    return fallback


def detect_worker_hardware(device: str | None = None) -> WorkerHardware:
    accelerator = resolve_device_type(device)
    if accelerator == "cuda":
        first = str(device or "").lower().removeprefix("cuda:").split(",")[0]
        index = int(first) if first.isdigit() else 0
        try:
            import torch

            props = torch.cuda.get_device_properties(index)
            with torch.cuda.device(index):
                bf16 = torch.cuda.is_bf16_supported(including_emulation=False)
            return WorkerHardware(
                "cuda", props.name[:160], props.total_memory, "bf16" if bf16 else "fp16"
            )
        except (ImportError, RuntimeError, AssertionError, ValueError, OSError):
            return WorkerHardware("cuda", "CUDA", None, None)
    if accelerator == "mps":
        try:
            import torch

            memory = torch.mps.recommended_max_memory()
        except (ImportError, RuntimeError, AttributeError, OSError):
            memory = None
        return WorkerHardware(
            "mps",
            _cpu_name("Apple Silicon"),
            memory or None,
            "bf16",
        )
    return WorkerHardware(
        "cpu",
        _cpu_name(platform.processor()[:160] or "CPU"),
        psutil.virtual_memory().total,
        "fp32",
    )


def recommend_train_batch(
    hardware: WorkerHardware, *, tile_size: int, nbs: int | None = None
) -> int:
    if hardware.accelerator == "cpu":
        return max(1, min(2 if tile_size > 1024 else 4, nbs or 4))
    if hardware.memory_bytes is None:
        return 1
    is_mps = hardware.accelerator == "mps"
    budget = hardware.memory_bytes * (0.65 if is_mps else 0.78)
    per_sample = (
        0.88 * GIB * (tile_size / 800) ** 2 * (2 if hardware.precision == "fp32" else 1)
    )
    capacity = int((budget - 0.55 * GIB) // per_sample)
    cap = max(1, min(capacity, 16 if is_mps else 32, nbs or 32))
    return next(batch for batch in (32, 16, 8, 4, 2, 1) if batch <= cap)


def hardware_profile(
    device: str | None, *, tile_size: int = 640, nbs: int | None = None
) -> HardwareProfile:
    hardware = detect_worker_hardware(device)
    device_type = hardware.accelerator
    train_batch = recommend_train_batch(hardware, tile_size=tile_size, nbs=nbs)
    memory = hardware.memory_bytes or 0
    cache = (
        min(4 * GIB, max(512 * MIB, int(memory * 0.2)))
        if device_type == "mps"
        else min(12 * GIB, max(GIB, int(psutil.virtual_memory().total * 0.25)))
    )
    if device_type == "mps":
        return HardwareProfile(
            hardware=hardware,
            train_batch=train_batch,
            frame_cache_bytes=cache,
            amp="bf16",
            channels_last=False,
            workers=0,  # Ultralytics forces workers=0 on MPS; threaded prefetch fills the gap.
            threaded_prefetch=True,
            infer_batch=16 if tile_size <= 1024 else 4,
        )

    if device_type == "cuda":
        infer_batch = (
            32
            if tile_size <= 1024 and memory >= 12 * 10**9
            else (16 if tile_size <= 1024 else 4)
        )
        return HardwareProfile(
            hardware=hardware,
            train_batch=train_batch,
            frame_cache_bytes=cache,
            amp="bf16" if hardware.precision == "bf16" else True,
            channels_last=True,
            workers=min(8, os.cpu_count() or 1),
            threaded_prefetch=False,
            infer_batch=infer_batch if memory else 1,
        )

    return HardwareProfile(
        hardware=hardware,
        train_batch=train_batch,
        frame_cache_bytes=cache,
        amp=False,
        channels_last=False,
        workers=0,
        threaded_prefetch=False,
        infer_batch=4,
    )


class ThreadedPrefetchLoader:
    """Overlap GIL-releasing NumPy/OpenCV batch preparation with MPS execution when workers=0."""

    def __init__(self, loader: Any, max_prefetch: int = 3) -> None:
        self._loader = loader
        self._max_prefetch = max(1, max_prefetch)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._loader, name)

    def __len__(self) -> int:
        return len(self._loader)

    def __iter__(self) -> Generator[Any, None, None]:
        pending: queue.Queue[Any] = queue.Queue(maxsize=self._max_prefetch)
        stopped = threading.Event()
        sentinel = object()

        def enqueue(item: Any) -> bool:
            while not stopped.is_set():
                try:
                    pending.put(item, timeout=_PREFETCH_POLL_SECONDS)
                    return True
                except queue.Full:
                    continue
            return False

        def produce() -> None:
            try:
                for batch in self._loader:
                    if not enqueue(batch):
                        return
            except BaseException as error:  # noqa: BLE001 - forward worker exceptions cleanly
                enqueue(error)
                return
            enqueue(sentinel)

        thread = threading.Thread(
            target=produce, name="seedctl-mps-prefetch", daemon=True
        )
        thread.start()
        try:
            while True:
                item = pending.get()
                if item is sentinel:
                    break
                if isinstance(item, BaseException):
                    raise item
                yield item
        finally:
            stopped.set()
            thread.join(timeout=1.0)


@contextmanager
def mps_bf16_autocast_context(enabled: bool) -> Iterator[None]:
    """Scope PyTorch's native MPS bfloat16 autocast to Ultralytics' training loop."""
    if not enabled:
        yield
        return
    import torch
    import ultralytics.engine.trainer as trainer_module
    from ultralytics.utils import torch_utils

    trainer_any: Any = trainer_module
    original_utils = torch_utils.autocast
    original_trainer = trainer_any.autocast

    def mps_aware_autocast(
        flag: bool | torch.dtype = True, device: str = "cuda"
    ) -> Any:
        if device == "mps" and flag is torch.bfloat16:
            return torch.amp.autocast("mps", dtype=torch.bfloat16, enabled=True)
        return original_utils(flag, device=device)

    torch_utils.autocast = mps_aware_autocast
    trainer_any.autocast = mps_aware_autocast
    try:
        yield
    finally:
        torch_utils.autocast = original_utils
        trainer_any.autocast = original_trainer
