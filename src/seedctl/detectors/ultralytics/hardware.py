"""Hardware-aware training and inference execution policies for Mac (MPS), NVIDIA (CUDA), and CPU."""

from __future__ import annotations

import os
import queue
import threading
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Literal

DeviceType = Literal["cuda", "mps", "cpu"]

_PREFETCH_POLL_SECONDS = 0.05


@dataclass(frozen=True)
class HardwareProfile:
    """Device-specific execution policy derived from the active accelerator."""

    device_type: DeviceType
    amp: bool | Literal["bf16"]
    channels_last: bool
    workers: int
    threaded_prefetch: bool
    infer_batch: int
    vram_bytes: int | None = None

    @property
    def uses_mps_bf16_autocast(self) -> bool:
        return self.device_type == "mps" and self.amp == "bf16"

    def to_dict(self) -> dict[str, Any]:
        return {
            "deviceType": self.device_type,
            "amp": self.amp,
            "channelsLast": self.channels_last,
            "workers": self.workers,
            "threadedPrefetch": self.threaded_prefetch,
            "inferBatch": self.infer_batch,
            "vramBytes": self.vram_bytes,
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


def _cuda_capabilities(device: str | None) -> tuple[bool, int | None]:
    try:
        import torch
    except ImportError:
        return False, None
    if not torch.cuda.is_available():
        return False, None
    index = 0
    if device:
        first = str(device).strip().lower().removeprefix("cuda:").split(",")[0]
        if first.isdigit():
            index = int(first)
    try:
        # Match Ultralytics' native-only check so Turing/Pascal GPUs fall back to FP16.
        bf16 = bool(torch.cuda.is_bf16_supported(including_emulation=False))
        vram_bytes = int(torch.cuda.get_device_properties(index).total_memory)
        return bf16, vram_bytes
    except Exception:  # noqa: BLE001 - fall back conservatively on driver probe errors
        return False, None


def hardware_profile(device: str | None, *, tile_size: int = 640) -> HardwareProfile:
    """Return the execution profile for Mac (MPS), NVIDIA (CUDA), or CPU."""
    device_type = resolve_device_type(device)
    if device_type == "mps":
        return HardwareProfile(
            device_type="mps",
            amp="bf16",
            channels_last=False,
            workers=0,  # Ultralytics forces workers=0 on MPS; threaded prefetch fills the gap.
            threaded_prefetch=True,
            infer_batch=16 if tile_size <= 1024 else 4,
        )

    if device_type == "cuda":
        bf16, vram_bytes = _cuda_capabilities(device)
        vram_gb = (vram_bytes / 1e9) if vram_bytes is not None else 12.0
        infer_batch = (
            32
            if tile_size <= 1024 and vram_gb >= 12
            else (16 if tile_size <= 1024 else 4)
        )
        return HardwareProfile(
            device_type="cuda",
            amp="bf16" if bf16 else True,
            channels_last=True,
            workers=min(8, os.cpu_count() or 4),
            threaded_prefetch=False,
            infer_batch=infer_batch,
            vram_bytes=vram_bytes,
        )

    return HardwareProfile(
        device_type="cpu",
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
