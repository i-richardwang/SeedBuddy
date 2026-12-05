from __future__ import annotations

import json
import logging
import os
import shutil
import sys
import threading
import time
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from typing import TextIO

from seedctl.io.files import write_text_atomically
from seedctl.io.http import require_success
from seedctl.worker.connection import (
    WorkerConnection,
    WorkerHttpClient,
    WorkerNotEnrolledError,
    WorkerProtocolError,
    WorkerRefusedError,
    WorkerSuspendedError,
)
from seedctl.worker.host.launchd import launch_agent_path, service_loaded, stop_service
from seedctl.worker.host.lock import running_alone
from seedctl.worker.host.logging import profile_logging
from seedctl.worker.host.profiles import (
    WorkerProfile,
    load_profile,
    profile_directory,
)
from seedctl.worker.host.runtime import running_profile
from seedctl.worker.process import process_exists
from seedctl.worker.service import load_worker_runtime, run_worker

LOGGER = logging.getLogger(__name__)

_SERVING = frozenset({"starting", "running", "training"})


def _check_device(device: str | None) -> None:
    if device is None or device == "cpu":
        return
    try:
        import torch
    except ImportError as error:
        raise RuntimeError("device validation requires seedctl[yolo]") from error
    if device == "mps" and not torch.backends.mps.is_available():
        raise RuntimeError("MPS is not available on this machine")
    if device.startswith("cuda"):
        if not torch.cuda.is_available():
            raise RuntimeError("CUDA is not available on this machine")
        index = int(device.partition(":")[2] or "0")
        if index >= torch.cuda.device_count():
            raise RuntimeError(f"CUDA device {index} is not available")


def _enrolled_worker(profile: WorkerProfile) -> str:
    client = WorkerHttpClient(
        WorkerConnection(server_url=profile.server_url, token=profile.token),
        timeout=30,
    )
    try:
        response = client.request("GET", "api/worker/ready")
        require_success(response)
        return str(response.json()["workerId"])
    except WorkerRefusedError as error:
        raise RuntimeError(str(error)) from error
    finally:
        client.close()


def preflight_profile(name: str, profile: WorkerProfile) -> tuple[str, ...]:
    settings = profile.settings(name)
    work = settings.work_dir
    work.mkdir(parents=True, exist_ok=True)
    if not os.access(work, os.W_OK):
        raise PermissionError(f"worker directory is not writable: {work}")
    worker = _enrolled_worker(profile)
    checks = [
        f"profile: {name}",
        f"server: {profile.server_url}",
        f"worker: {worker}",
        f"work directory: {work}",
    ]
    load_worker_runtime()
    checks.append("runtime: ultralytics")
    _check_device(profile.device)
    if profile.device:
        checks.append(f"device: {profile.device}")
    return tuple(checks)


def doctor_profile(name: str) -> tuple[str, ...]:
    return preflight_profile(name, load_profile(name))


@contextmanager
def _status_stream(hosted: bool) -> Iterator[TextIO | None]:
    if not hosted:
        yield None
        return
    # Redirect fd 1 as well as Python prints: native libraries and children inherit stderr.
    sys.stdout.flush()
    stdout = sys.stdout.fileno()
    with os.fdopen(os.dup(stdout), "w", encoding="utf-8") as events:
        os.dup2(sys.stderr.fileno(), stdout)
        try:
            yield events
        finally:
            sys.stdout.flush()
            os.dup2(events.fileno(), stdout)


def run_profile(name: str, *, hosted: bool = False) -> int:
    directory = profile_directory(name)
    directory.mkdir(parents=True, exist_ok=True)
    state, detail, code = "stopped", None, 0

    def report(state: str, detail: str | None = None) -> None:
        document = {"state": state, **({"detail": detail} if detail else {})}
        write_text_atomically(
            directory / "status.json",
            json.dumps({**document, "pid": os.getpid()}) + "\n",
        )
        if events is not None:
            try:
                print(json.dumps(document), file=events, flush=True)
            except BrokenPipeError:
                pass  # The supervisor closed its pipe; stdin EOF drives shutdown.

    with (
        _status_stream(hosted) as events,
        profile_logging(directory / "worker.log"),
        running_profile(
            directory,
            hosted=hosted,
            on_closed=lambda: report(state, detail=detail),
        ) as control,
    ):
        report("starting")
        try:
            profile = load_profile(name)

            def ready() -> None:
                report("running")

            def training(active: bool) -> None:
                report("training" if active else "running")

            run_worker(
                profile.settings(name),
                control,
                on_ready=ready,
                on_training=training,
            )
        except WorkerNotEnrolledError as error:
            state, detail = "unenrolled", str(error)
        except WorkerSuspendedError as error:
            state, detail = "suspended", str(error)
        except WorkerProtocolError as error:
            state, detail = "incompatible", str(error)
        except Exception as error:
            LOGGER.exception("worker stopped after an error")
            state, detail, code = "failed", str(error), 1
        if detail is not None and code == 0:
            # A refusal exits cleanly so launchd does not keep retrying it.
            LOGGER.error("worker stopped: %s", detail)
    return code


def _read_status(name: str) -> dict[str, object] | None:
    path = profile_directory(name) / "status.json"
    if not path.is_file():
        return None
    value = json.loads(path.read_text(encoding="utf-8"))
    return value if isinstance(value, dict) else None


def _serving(pid: object) -> bool:
    return isinstance(pid, int) and process_exists(pid)


def profile_summary(name: str) -> str:
    profile = load_profile(name)
    status = _read_status(name)
    state = str(status.get("state")) if status else "never started"
    if status and state in _SERVING and not _serving(status.get("pid")):
        state = "stale"
    if status and status.get("detail"):
        state = f"{state}: {status['detail']}"
    device = profile.device or "auto"
    service = "loaded" if service_loaded(name) else "not loaded"
    return f"{name}\t{state}\t{service}\t{device}"


def remove_profile(name: str) -> None:
    directory = profile_directory(name)
    if not (directory / "config.toml").is_file():
        raise FileNotFoundError(f"worker profile does not exist: {name}")
    if sys.platform == "darwin":
        stop_service(name)
        launch_agent_path(name).unlink(missing_ok=True)
    # Refuse to remove a foreground worker while it owns its work directory.
    with running_alone(directory, threading.Event(), wait=0):
        (directory / "config.toml").unlink()
    shutil.rmtree(directory)


def tail_log(name: str, *, lines: int, follow: bool) -> None:
    if lines <= 0:
        raise ValueError("log line count must be positive")
    path = profile_directory(name) / "worker.log"
    if not path.exists():
        return
    handle = path.open(encoding="utf-8", errors="replace")
    try:
        for line in deque(handle, maxlen=lines):
            print(line, end="")
        while follow:
            line = handle.readline()
            if line:
                print(line, end="", flush=True)
                continue
            try:
                rotated = path.stat().st_ino != os.fstat(handle.fileno()).st_ino
            except FileNotFoundError:
                rotated = False
            if rotated:
                handle.close()
                handle = path.open(encoding="utf-8", errors="replace")
            else:
                time.sleep(0.25)
    finally:
        handle.close()


def probe_device() -> dict[str, str]:
    try:
        import torch
    except (ImportError, OSError) as error:
        return {"error": str(error)}

    errors = []
    try:
        devices = [f"cuda:{index}" for index in range(torch.cuda.device_count())]
        if torch.backends.mps.is_available():
            devices.append("mps")
        for device in devices:
            try:
                with torch.enable_grad():
                    x = torch.ones((8, 8), device=device, requires_grad=True)
                    (x @ x).sum().backward()
                    if device == "mps":
                        torch.mps.synchronize()
                        return {"id": device, "name": "Apple Metal"}
                    torch.cuda.synchronize(device)
                return {"id": device, "name": torch.cuda.get_device_name(device)}
            except RuntimeError as error:
                errors.append(f"{device}: {error}")
    except (RuntimeError, OSError) as error:
        errors.append(str(error))
    return {"error": "; ".join(errors) or "PyTorch could not use a CUDA or MPS device"}
