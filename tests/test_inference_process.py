from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path

import psutil
import pytest

from seedctl.detectors.contract import RuntimeDescriptor
from seedctl.detectors.ultralytics.hardware import WorkerHardware
from seedctl.io.image_io import InvalidImageError
from seedctl.worker.connection import (
    WorkerNotEnrolledError,
    WorkerProtocolError,
    WorkerRefusedError,
    WorkerSuspendedError,
)
from seedctl.worker.inference_process import (
    InferenceExecutionError,
    InferenceProcess,
    _error_code,
    _execute,
)
from seedctl.worker.session import DEFAULT_POLL_SECONDS, WorkerSession, WorkerSettings


def warm_child(connection, settings, session):
    count = 0
    while True:
        connection.recv()
        count += 1
        connection.send(("result", {"pid": os.getpid(), "count": count}))


def blocked_child(connection, settings, session):
    connection.recv()
    time.sleep(600)


def crash_child(connection, settings, session):
    connection.recv()
    os._exit(2)


def process(tmp_path: Path, monkeypatch, target, processes) -> InferenceProcess:
    settings = WorkerSettings(
        server_url="https://example.test",
        token="secret",
        work_dir=tmp_path,
        device=None,
        poll_seconds=DEFAULT_POLL_SECONDS,
    )
    session = WorkerSession(
        "test",
        "2026-10-27T00:00:00Z",
        RuntimeDescriptor("b" * 64),
        WorkerHardware("cpu", "Test CPU", 8 * 1024**3, "fp32"),
    )
    monkeypatch.setattr("seedctl.worker.inference_process._execute", target)
    return InferenceProcess(settings, session, processes)


def test_execution_process_is_warm_across_tasks(tmp_path, monkeypatch, processes):
    worker = process(tmp_path, monkeypatch, warm_child, processes)
    threads = set(threading.enumerate())
    try:
        first = worker.run(None, time.monotonic() + 20, lambda: None)  # type: ignore[arg-type]
        second = worker.run(None, time.monotonic() + 20, lambda: None)  # type: ignore[arg-type]
        assert first["pid"] == second["pid"]
        assert second["count"] == 2
    finally:
        worker.close()
    assert isinstance(first["pid"], int)
    assert not psutil.pid_exists(first["pid"])
    assert set(threading.enumerate()) <= threads


def test_blocked_native_call_is_killed_and_the_process_can_restart(
    tmp_path, monkeypatch, processes
):
    worker = process(tmp_path, monkeypatch, blocked_child, processes)
    deadline = time.monotonic() + 1

    def check():
        if time.monotonic() >= deadline:
            raise TimeoutError("deadline")

    try:
        with pytest.raises(TimeoutError):
            worker.run(None, deadline, check)  # type: ignore[arg-type]
        assert worker._process is None
        monkeypatch.setattr("seedctl.worker.inference_process._execute", warm_child)
        assert worker.run(None, time.monotonic() + 20, lambda: None)["count"] == 1  # type: ignore[arg-type]
    finally:
        worker.close()
    assert worker._process is None


def test_crashed_process_is_reported_without_waiting_for_the_deadline(
    tmp_path, monkeypatch, processes
):
    worker = process(tmp_path, monkeypatch, crash_child, processes)
    try:
        with pytest.raises(RuntimeError, match="disconnected|exited"):
            worker.run(None, time.monotonic() + 20, lambda: None)  # type: ignore[arg-type]
    finally:
        worker.close()
    assert worker._process is None


def partial_reply_child(connection, settings, session):
    import struct

    connection.recv()
    os.write(connection.fileno(), struct.pack("!i", 1024) + b"partial")
    time.sleep(600)


@pytest.mark.skipif(
    sys.platform == "win32", reason="a Windows pipe carries whole messages"
)
def test_partial_pipe_frame_cannot_block_the_supervisor(
    tmp_path, monkeypatch, processes
):
    worker = process(tmp_path, monkeypatch, partial_reply_child, processes)
    threads = set(threading.enumerate())
    deadline = time.monotonic() + 1

    def check():
        if time.monotonic() >= deadline:
            raise TimeoutError("deadline")

    try:
        with pytest.raises(TimeoutError):
            worker.run(None, deadline, check)  # type: ignore[arg-type]
    finally:
        worker.close()
    assert set(threading.enumerate()) <= threads


def _execute_refusal(connection, settings, session, status: int):
    import multiprocessing

    from seedctl.worker import inference_process as module

    class RefusingDetector:
        artifact_digest = "a" * 64
        runtime = session.runtime

        def predict(self, *_args):
            raise RuntimeError("unreachable")

    class RefusingClient:
        def __init__(self, _worker):
            pass

        def _refuse(self):
            if status == 401:
                raise WorkerNotEnrolledError()
            if status == 403:
                raise WorkerSuspendedError("suspended account")
            raise WorkerProtocolError("protocol mismatch")

        def download(self, _digest, deadline):
            self._refuse()

        def weights(self, _version_id, deadline):
            self._refuse()

    original_client = module.InferenceClient
    original_models = module.ModelStore
    module.InferenceClient = RefusingClient  # type: ignore[assignment]
    try:
        _ = multiprocessing
        _execute(connection, settings, session)
    finally:
        module.InferenceClient = original_client
        module.ModelStore = original_models


def _run_refusal_401(connection, settings, session):
    _execute_refusal(connection, settings, session, 401)


def _run_refusal_403(connection, settings, session):
    _execute_refusal(connection, settings, session, 403)


def _run_refusal_426(connection, settings, session):
    _execute_refusal(connection, settings, session, 426)


@pytest.mark.parametrize(
    ("target", "expected", "match"),
    [
        (_run_refusal_401, WorkerNotEnrolledError, "Workers page"),
        (_run_refusal_403, WorkerSuspendedError, "suspended account"),
        (_run_refusal_426, WorkerProtocolError, "protocol mismatch"),
    ],
)
def test_worker_refusal_in_child_propagates_exact_subclass(
    tmp_path, monkeypatch, processes, target, expected, match
):
    from seedctl.worker.inference_protocol import Assignment

    manifest = json.loads(
        (
            Path(__file__).parent / "fixtures/contracts/inference-assignment-yolo.json"
        ).read_text()
    )["manifest"]
    assignment = Assignment.from_document(
        {
            "manifest": manifest,
            "image": "c" * 64,
            "coverage": None,
            "attempt": 1,
            "serverTime": "2026-10-27T00:00:00Z",
            "deadlineAt": "2026-10-27T00:15:00Z",
        }
    )
    worker = process(tmp_path, monkeypatch, target, processes)
    try:
        with pytest.raises(expected, match=match) as caught:
            worker.run(assignment, time.monotonic() + 20, lambda: None)
        assert isinstance(caught.value, WorkerRefusedError)
    finally:
        worker.close()


def _invalid_image_child(connection, settings, session):
    from pathlib import Path as _Path

    from seedctl.worker import inference_process as module

    class FakeImage:
        def result(self):
            return _Path("corrupt.avif")

    class FakeImages:
        def __init__(self, _root):
            pass

        def fetch(self, _digest, _download):
            return FakeImage()

        def release(self, _digest):
            pass

        def close(self):
            pass

    class CorruptDetector:
        artifact_digest = "a" * 64
        runtime = session.runtime

        def predict(self, *_args):
            from PIL import UnidentifiedImageError

            raise UnidentifiedImageError("cannot identify image file")

    class FakeModels:
        def __init__(self, *_args):
            pass

        def load(self, *_args):
            return CorruptDetector()

        def unload(self):
            pass

    module.ImageCache = FakeImages  # type: ignore[assignment]
    module.ModelStore = FakeModels  # type: ignore[assignment]
    _execute(connection, settings, session)


def test_corrupt_image_in_child_reports_invalid_input(tmp_path, monkeypatch, processes):
    from seedctl.worker.inference_protocol import Assignment

    manifest = json.loads(
        (
            Path(__file__).parent / "fixtures/contracts/inference-assignment-yolo.json"
        ).read_text()
    )["manifest"]
    assignment = Assignment.from_document(
        {
            "manifest": manifest,
            "image": "c" * 64,
            "coverage": None,
            "attempt": 1,
            "serverTime": "2026-10-27T00:00:00Z",
            "deadlineAt": "2026-10-27T00:15:00Z",
        }
    )
    worker = process(tmp_path, monkeypatch, _invalid_image_child, processes)
    try:
        with pytest.raises(InferenceExecutionError, match="cannot identify") as caught:
            worker.run(assignment, time.monotonic() + 20, lambda: None)
        assert caught.value.code == "invalid_input"
    finally:
        worker.close()


def test_error_classification_distinguishes_invalid_input_from_transport_and_model_errors():
    from PIL import UnidentifiedImageError
    from PIL.Image import DecompressionBombError

    assert _error_code(InvalidImageError("bad avif")) == "invalid_input"
    assert _error_code(UnidentifiedImageError("bad bytes")) == "invalid_input"
    assert _error_code(DecompressionBombError("too big")) == "invalid_input"
    assert _error_code(ValueError("cuda device unavailable")) == "execution"
    assert _error_code(OSError("disk error")) == "transport"


def _echo_timeout_child(connection, settings, session):
    _assignment, timeout = connection.recv()
    connection.send(("result", {"timeout": timeout}))


def test_run_sends_relative_timeout_seconds_not_monotonic_epoch(
    tmp_path, monkeypatch, processes
):
    worker = process(tmp_path, monkeypatch, _echo_timeout_child, processes)
    try:
        reply = worker.run(None, time.monotonic() + 12.5, lambda: None)  # type: ignore[arg-type]
        assert isinstance(reply["timeout"], float)
        assert 0.0 < reply["timeout"] <= 12.5
    finally:
        worker.close()
