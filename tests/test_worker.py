from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from itertools import repeat
from pathlib import Path

import httpx
import pytest
from conftest import heartbeat_receipt

from seedctl.contracts.protocol import WORKER_PROTOCOL, WORKER_PROTOCOL_HEADER
from seedctl.contracts.validation import validate_wire_contract
from seedctl.detectors.contract import RuntimeDescriptor
from seedctl.detectors.ultralytics.hardware import WorkerHardware
from seedctl.worker import session as worker_session
from seedctl.worker.connection import (
    WorkerConnection,
    WorkerNotEnrolledError,
    WorkerProtocolError,
    WorkerSuspendedError,
)
from seedctl.worker.service import Worker
from seedctl.worker.session import (
    DEFAULT_POLL_SECONDS,
    LeaseLostError,
    SessionSupersededError,
    WorkerClient,
    WorkerSession,
    WorkerSettings,
    keep_work,
)

ULTRALYTICS = RuntimeDescriptor(fingerprint="c" * 64)


class Workbench:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.enrolled = True
        self.protocol = WORKER_PROTOCOL

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request.url.path)
        if request.headers.get(WORKER_PROTOCOL_HEADER) != str(self.protocol):
            return httpx.Response(
                426, text=f"This workbench speaks worker protocol {self.protocol}"
            )
        if not self.enrolled:
            return httpx.Response(401)
        if request.url.path == "/api/worker/heartbeat":
            validate_wire_contract(
                "worker-heartbeat", json.loads(request.content), "heartbeat"
            )
            return httpx.Response(200, json=heartbeat_receipt())
        if request.url.path == "/api/worker/training/claim":
            return httpx.Response(200, json={"run": None})
        if request.url.path == "/api/worker/inference/claim":
            return httpx.Response(200, json={"assignment": None})
        return httpx.Response(404)


def _worker(
    tmp_path: Path,
    monkeypatch,
    runtime: RuntimeDescriptor,
    processes,
    on_training: Callable[[bool], None] = lambda _active: None,
) -> tuple[Worker, Workbench]:
    monkeypatch.setattr(
        worker_session, "ultralytics_runtime_descriptor", lambda: runtime
    )
    workbench = Workbench()
    settings = WorkerSettings(
        server_url="https://example.test",
        token="secret",
        work_dir=tmp_path,
        device=None,
        poll_seconds=DEFAULT_POLL_SECONDS,
    )
    worker = Worker(
        settings,
        on_training=on_training,
        processes=processes,
        transport=httpx.MockTransport(workbench),
    )
    return worker, workbench


def test_a_worker_that_can_train_asks_for_a_run_before_an_image(
    tmp_path: Path, monkeypatch, processes
) -> None:
    served, workbench = _worker(tmp_path, monkeypatch, ULTRALYTICS, processes)
    try:
        assert served.serve_once(threading.Event()) is False
    finally:
        served.close()
    assert workbench.calls == [
        "/api/worker/heartbeat",
        "/api/worker/training/claim",
        "/api/worker/inference/claim",
    ]


def test_a_stopping_worker_takes_nothing(
    tmp_path: Path, monkeypatch, processes
) -> None:
    served, workbench = _worker(tmp_path, monkeypatch, ULTRALYTICS, processes)
    stopped = threading.Event()
    stopped.set()
    try:
        assert served.serve_once(stopped) is False
    finally:
        served.close()
    assert workbench.calls == ["/api/worker/heartbeat"]


def test_drain_during_claim_finishes_that_task_and_takes_no_more(
    tmp_path, monkeypatch, processes
):
    from seedctl.worker import service

    served, workbench = _worker(tmp_path, monkeypatch, ULTRALYTICS, processes)
    draining, stopped = threading.Event(), threading.Event()
    completed = []

    def claim():
        draining.set()
        return object()

    def train(*_args, **options):
        assert not options["stopped"].is_set()
        completed.append("trained")

    monkeypatch.setattr(served.training, "claim", claim)
    monkeypatch.setattr(service, "serve_training_claim", train)
    try:
        assert served.serve_once(stopped, draining)
        assert not served.serve_once(stopped, draining)
        assert completed == ["trained"]
        assert workbench.calls == ["/api/worker/heartbeat", "/api/worker/heartbeat"]
    finally:
        served.close()


def test_a_removed_worker_stops_instead_of_retrying(
    tmp_path: Path, monkeypatch, processes
) -> None:
    served, workbench = _worker(tmp_path, monkeypatch, ULTRALYTICS, processes)
    workbench.enrolled = False
    try:
        with pytest.raises(WorkerNotEnrolledError):
            served.serve_once(threading.Event())
    finally:
        served.close()
    assert workbench.calls == ["/api/worker/heartbeat"]


def test_a_worker_of_another_protocol_revision_stops_instead_of_retrying(
    tmp_path: Path, monkeypatch, processes
) -> None:
    served, workbench = _worker(tmp_path, monkeypatch, ULTRALYTICS, processes)
    workbench.protocol = WORKER_PROTOCOL + 1
    try:
        with pytest.raises(
            WorkerProtocolError, match=f"protocol {WORKER_PROTOCOL + 1}"
        ):
            served.serve_once(threading.Event())
    finally:
        served.close()
    assert workbench.calls == ["/api/worker/heartbeat"]


def test_training_stops_the_inference_process_and_releases_its_own_allocations(
    tmp_path: Path, monkeypatch, processes
) -> None:
    from seedctl.worker import service as worker

    reported: list[bool] = []
    served, _ = _worker(tmp_path, monkeypatch, ULTRALYTICS, processes, reported.append)
    events: list[str] = []
    claims = iter([None, object(), object()])
    monkeypatch.setattr(served.training, "claim", lambda: next(claims))
    monkeypatch.setattr(
        served.runner, "run_once", lambda _stopped: events.append("inference") or True
    )
    monkeypatch.setattr(
        served.runner, "close", lambda: events.append("close inference")
    )
    monkeypatch.setattr(worker, "release_accelerator", lambda: events.append("release"))

    def train(*args, **kwargs):
        assert events[-1] == "close inference"
        events.append("training")

    monkeypatch.setattr(worker, "serve_training_claim", train)
    try:
        assert served.serve_once(threading.Event()) is True
        assert served.serve_once(threading.Event()) is True
        assert events == ["inference", "close inference", "training", "release"]
        assert reported == [True, False]

        def fail(*args, **kwargs):
            raise RuntimeError("training failed")

        monkeypatch.setattr(worker, "serve_training_claim", fail)
        with pytest.raises(RuntimeError, match="training failed"):
            served.serve_once(threading.Event())
        assert events[-2:] == ["close inference", "release"]
        assert reported == [True, False, True, False]
    finally:
        served.close()


WORK: dict[str, object] = {"kind": "training", "runId": "train-one", "attempt": 1}


@contextmanager
def _beating(
    monkeypatch, replies: Iterable[httpx.Response | Exception]
) -> Iterator[tuple[WorkerClient, list[dict[str, object]]]]:
    """A client that answers its heartbeats with `replies`, then keeps holding the work."""
    monkeypatch.setattr(worker_session, "HEARTBEAT_SECONDS", 0.001)
    monkeypatch.setattr(worker_session, "INITIAL_BACKOFF", 0.001)
    monkeypatch.setattr("seedctl.worker.connection.time.sleep", lambda _: None)
    pending = iter(replies)
    beats: list[dict[str, object]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/worker/heartbeat"
        document = json.loads(request.content)
        validate_wire_contract("worker-heartbeat", document, "heartbeat")
        beats.append(document)
        if "activeWork" not in document:
            return httpx.Response(200, json=heartbeat_receipt())
        reply = next(pending, None)
        if isinstance(reply, Exception):
            raise reply
        if isinstance(reply, httpx.Response):
            return reply
        return httpx.Response(200, json=heartbeat_receipt(True))

    client = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        WorkerSession(
            "trainer-session",
            "2026-08-27T00:00:00+00:00",
            ULTRALYTICS,
            WorkerHardware("cpu", "Test CPU", 8 * 1024**3, "fp32"),
        ),
        transport=httpx.MockTransport(respond),
    )
    try:
        client.heartbeat()
        yield client, beats
    finally:
        client.close()


def _until(condition: Callable[[], bool]) -> None:
    give_up = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < give_up
        time.sleep(0.001)


def test_heartbeats_name_the_work_until_the_workbench_takes_it_back(monkeypatch):
    held = httpx.Response(200, json=heartbeat_receipt(True))
    taken = httpx.Response(200, json=heartbeat_receipt(False))
    with (
        _beating(monkeypatch, [held, taken]) as (client, beats),
        pytest.raises(LeaseLostError, match="stopped or reassigned"),
        keep_work(client, WORK) as lost,
    ):
        _until(lost)
        raise RuntimeError("the body stops however it likes")
    assert [beat.get("activeWork") for beat in beats] == [None, WORK, WORK]


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (401, WorkerNotEnrolledError),
        (403, WorkerSuspendedError),
        (426, WorkerProtocolError),
        (409, LeaseLostError),
        (422, LeaseLostError),
    ],
)
def test_refusals_stop_the_worker_or_just_its_work(monkeypatch, status, error):
    with (
        _beating(monkeypatch, [httpx.Response(status)]) as (client, beats),
        pytest.raises(error),
        keep_work(client, WORK) as lost,
    ):
        _until(lost)
        raise RuntimeError("stopped")
    assert len(beats) == 2


@pytest.mark.parametrize("network", [True, False])
def test_work_survives_transient_heartbeat_failures(monkeypatch, network):
    # Each beat makes three requests of its own, so this outlasts more than one of them.
    outage: list[httpx.Response | Exception] = [
        httpx.ConnectError("offline") if network else httpx.Response(503)
        for _ in range(7)
    ]
    with (
        _beating(monkeypatch, outage) as (client, beats),
        keep_work(client, WORK) as lost,
    ):
        _until(lambda: len(beats) > len(outage) + 2)
        assert not lost()


def test_an_outage_longer_than_the_lease_loses_the_work(monkeypatch):
    offline = repeat(httpx.Response(503))
    with (
        _beating(monkeypatch, offline) as (client, _beats),
        pytest.raises(LeaseLostError, match="lapsed"),
    ):
        client.lease_until = time.monotonic() + 0.05
        with keep_work(client, WORK) as lost:
            _until(lost)
            assert time.monotonic() >= client.lease_until
            raise RuntimeError("stopped")


def test_a_permanent_refusal_also_stops_a_worker_that_finished_its_write(monkeypatch):
    with (
        _beating(monkeypatch, [httpx.Response(401)]) as (client, _beats),
        pytest.raises(WorkerNotEnrolledError),
        keep_work(client, WORK) as lost,
    ):
        _until(lost)


def test_finished_work_is_not_failed_by_a_heartbeat_that_crosses_its_last_write(
    monkeypatch,
):
    gone = httpx.Response(200, json=heartbeat_receipt(False))
    with (
        _beating(monkeypatch, [gone]) as (client, _beats),
        keep_work(client, WORK) as lost,
    ):
        _until(lost)


def test_heartbeat_409_stops_worker_instead_of_looping(
    tmp_path: Path, monkeypatch, processes
) -> None:
    from seedctl.worker import service
    from seedctl.worker.control import WorkerControl

    monkeypatch.setattr(
        worker_session, "ultralytics_runtime_descriptor", lambda: ULTRALYTICS
    )
    calls: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(409, text="Worker has a newer active session")

    settings = WorkerSettings(
        server_url="https://example.test",
        token="secret",
        work_dir=tmp_path,
        device=None,
        poll_seconds=0.01,
    )
    real_worker = Worker(
        settings,
        on_training=lambda _active: None,
        processes=processes,
        transport=httpx.MockTransport(respond),
    )
    monkeypatch.setattr(service, "Worker", lambda *_args, **_kwargs: real_worker)
    control = WorkerControl(processes)
    service.run_worker(
        settings, control, on_ready=lambda: None, on_training=lambda _active: None
    )
    assert calls == ["/api/worker/heartbeat"]


def test_keep_work_propagates_session_superseded_even_after_body_finishes(monkeypatch):
    with (
        _beating(monkeypatch, [httpx.Response(409, text="superseded")]) as (
            client,
            _beats,
        ),
        pytest.raises(SessionSupersededError, match="superseded"),
        keep_work(client, WORK) as lost,
    ):
        _until(lost)
