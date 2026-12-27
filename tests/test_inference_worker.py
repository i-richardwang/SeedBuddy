from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from conftest import detection_document, heartbeat_receipt

from seedctl.detectors.contract import RuntimeDescriptor
from seedctl.detectors.ultralytics.hardware import WorkerHardware
from seedctl.worker import inference
from seedctl.worker import session as worker_session
from seedctl.worker.connection import WorkerConnection, WorkerSuspendedError
from seedctl.worker.inference import InferenceRunner
from seedctl.worker.inference_process import InferenceExecutionError
from seedctl.worker.inference_protocol import Assignment, InferenceClient
from seedctl.worker.session import LeaseLostError, WorkerClient, WorkerSession

RUNTIME = RuntimeDescriptor(fingerprint="b" * 64)
SESSION = WorkerSession(
    "test-session",
    "2026-08-27T00:00:00+00:00",
    RUNTIME,
    WorkerHardware("cpu", "Test CPU", 8 * 1024**3, "fp32"),
)
MANIFEST = json.loads(
    (
        Path(__file__).parent / "fixtures/contracts/inference-assignment-yolo.json"
    ).read_text()
)["manifest"]
DOCUMENT = {
    "manifest": MANIFEST,
    "image": "c" * 64,
    "coverage": None,
    "attempt": 3,
    "serverTime": "2026-10-27T00:00:00Z",
    "deadlineAt": "2026-10-27T00:15:00Z",
}


class Workbench:
    def __init__(self, *, held: bool = True, result_status: int = 200):
        self.assignments: list[dict[str, Any]] = [
            DOCUMENT,
            {**DOCUMENT, "image": "d" * 64},
        ]
        self.calls: list[httpx.Request] = []
        self.held = held
        self.result_status = result_status

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        path = request.url.path
        if path.endswith("/claim"):
            return httpx.Response(
                200,
                json={
                    "assignment": self.assignments.pop(0) if self.assignments else None
                },
            )
        if path.endswith("/heartbeat"):
            work = json.loads(request.content).get("activeWork")
            return httpx.Response(
                200, json=heartbeat_receipt(None if work is None else self.held)
            )
        if "/results/" in path:
            return httpx.Response(self.result_status, json={})
        return httpx.Response(200, json={})

    def client(self) -> InferenceClient:
        return _client(self)


def _client(respond) -> InferenceClient:
    """A client that has sent the heartbeat every claim follows."""
    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(respond),
    )
    worker.heartbeat()
    return InferenceClient(worker)


class Process:
    def __init__(self, action=None):
        self.action = action
        self.closed = 0

    def run(self, assignment, deadline, check):
        check()
        if self.action:
            self.action(check)
        return detection_document(assignment.image)

    def close(self):
        self.closed += 1


def test_shared_assignment_contract():
    a = Assignment.from_document(DOCUMENT)
    assert a.manifest.artifact["kind"] == "ultralytics"


def test_assignment_requires_an_attempt_and_valid_deadlines():
    with pytest.raises(ValueError, match="assignment.*required property"):
        Assignment.from_document({"manifest": MANIFEST, "image": "c" * 64})
    with pytest.raises(ValueError, match="deadline"):
        Assignment.from_document({**DOCUMENT, "deadlineAt": DOCUMENT["serverTime"]})


def test_worker_claims_only_one_task_and_fences_its_result():
    server = Workbench()
    client = server.client()
    process = Process()
    runner = InferenceRunner(client, process)  # type: ignore[arg-type]
    try:
        assert runner.run_once(threading.Event())
        assert len(server.assignments) == 1
        assert [r.method for r in server.calls] == ["POST", "POST", "PUT"]
        assert not server.calls[-1].url.params
        assert server.calls[-1].headers["SeedBuddy-Worker-Session"] == "test-session"
        assert server.calls[-1].headers["SeedBuddy-Attempt"] == "3"
        assert process.closed == 0
        assert runner.run_once(threading.Event())
        assert len(server.assignments) == 0
    finally:
        runner.close()
        client.worker.close()


def test_execution_errors_are_attempt_failures_not_detection_results():
    server = Workbench()
    client = server.client()

    def fail(check):
        raise InferenceExecutionError("execution", "GPU error")

    process = Process(fail)
    try:
        assert InferenceRunner(client, process).run_once(threading.Event())  # type: ignore[arg-type]
        assert not any(r.method == "PUT" for r in server.calls)
        request = server.calls[-1]
        assert request.url.path.endswith("/fail")
        assert json.loads(request.read()) == {
            "failure": {"code": "execution", "message": "GPU error"},
        }
        assert process.closed == 1
    finally:
        client.worker.close()


def test_lost_work_stops_execution_and_prevents_late_result(monkeypatch):
    monkeypatch.setattr(worker_session, "HEARTBEAT_SECONDS", 0)
    server = Workbench(held=False)
    client = server.client()

    def run_until_stopped(check):
        give_up = time.monotonic() + 5
        while time.monotonic() < give_up:
            check()
            time.sleep(0.001)

    process = Process(run_until_stopped)
    try:
        with pytest.raises(LeaseLostError):
            InferenceRunner(client, process).run_once(threading.Event())  # type: ignore[arg-type]
        assert process.closed == 1
        assert json.loads(server.calls[-1].content)["activeWork"] == {
            "kind": "inference",
            "versionId": MANIFEST["modelVersionId"],
            "digest": "c" * 64,
            "attempt": 3,
        }
        assert not any(r.method == "PUT" for r in server.calls)
    finally:
        client.worker.close()


def test_execution_deadline_stops_a_worker_whose_session_is_alive(monkeypatch):
    server = Workbench()
    client = server.client()
    clock = [time.monotonic()]
    monkeypatch.setattr(inference, "time", SimpleNamespace(monotonic=lambda: clock[0]))

    def hang(check):
        clock[0] += 901
        check()

    process = Process(hang)
    try:
        assert InferenceRunner(client, process).run_once(threading.Event())  # type: ignore[arg-type]
        assert process.closed == 1
        assert not any(r.method == "PUT" for r in server.calls)
    finally:
        client.worker.close()


def test_stopping_worker_releases_attempt_by_failure():
    server = Workbench()
    client = server.client()
    stopped = threading.Event()

    def stop(check):
        stopped.set()
        check()

    try:
        assert InferenceRunner(client, Process(stop)).run_once(stopped)  # type: ignore[arg-type]
        assert json.loads(server.calls[-1].read())["failure"]["code"] == "interrupted"
        assert not any(r.method == "PUT" for r in server.calls)
    finally:
        client.worker.close()


def test_result_transport_retries_keep_the_same_attempt_and_payload():
    server = Workbench()
    original = server.__call__
    results = []

    def transport(request):
        if request.method == "PUT":
            results.append((str(request.url), request.read()))
            if len(results) == 1:
                raise httpx.ReadError("response lost")
        return original(request)

    client = _client(transport)
    try:
        assert InferenceRunner(client, Process()).run_once(threading.Event())  # type: ignore[arg-type]
        assert len(results) == 2 and results[0] == results[1]
    finally:
        client.worker.close()


def test_inference_network_deadline_bounds_a_streaming_response():
    class SlowStream(httpx.SyncByteStream):
        def __iter__(self):
            for _ in range(100):
                time.sleep(0.01)
                yield b"x"

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, stream=SlowStream())
        ),
    )
    started = time.monotonic()
    try:
        with pytest.raises(httpx.TimeoutException):
            worker.request("GET", "slow", deadline=started + 0.03)
        assert time.monotonic() - started < 0.5
    finally:
        worker.close()


def test_bounded_http_decodes_compressed_responses_once():
    import gzip

    worker = WorkerClient(
        WorkerConnection(server_url="https://example.test", token="secret"),
        SESSION,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                headers={"content-encoding": "gzip"},
                content=gzip.compress(b"result"),
            )
        ),
    )
    try:
        assert (
            worker.request("GET", "result", deadline=time.monotonic() + 5).content
            == b"result"
        )
    finally:
        worker.close()


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (
            {
                "instances": [
                    {
                        "id": "1",
                        "class": "seed",
                        "score": float("nan"),
                        "bbox": {"x": 0, "y": 0, "width": 1, "height": 1},
                    }
                ]
            },
            r"instances\[0\].score must be finite",
        ),
        (
            {
                "instances": [
                    {
                        "id": "1",
                        "class": "seed",
                        "score": 1.1,
                        "bbox": {"x": 0, "y": 0, "width": 1, "height": 1},
                    }
                ]
            },
            r"instances\[0\].score.*shared contract",
        ),
        (
            {
                "instances": [
                    {
                        "id": "1",
                        "class": "seed",
                        "score": 0.5,
                        "bbox": {"x": 0, "y": 0, "width": 0, "height": 1},
                    }
                ]
            },
            r"instances\[0\].bbox.width.*shared contract",
        ),
    ],
)
def test_outbound_detection_is_validated_before_any_network_request(change, reason):
    server = Workbench()
    client = server.client()
    try:
        with pytest.raises(ValueError, match=reason):
            client.put_result(
                Assignment.from_document(DOCUMENT),
                {**detection_document("c" * 64), **change},
                time.monotonic() + 10,
            )
        assert [r.url.path for r in server.calls] == ["/api/worker/heartbeat"]
    finally:
        client.worker.close()


def test_each_download_uses_its_call_deadline(monkeypatch):
    server = Workbench()
    client = server.client()
    deadlines = []

    def request(method, url, *, deadline):
        deadlines.append(deadline)
        return httpx.Response(
            200,
            content=b"bytes",
            request=httpx.Request(method, "https://example.test/" + url),
        )

    monkeypatch.setattr(client.worker, "request", request)
    try:
        assert client.download("c" * 64, 100.0) == b"bytes"
        assert client.weights("model-one", 200.0) == b"bytes"
        assert client.download("d" * 64, 300.0) == b"bytes"
        assert deadlines == [100.0, 200.0, 300.0]
    finally:
        client.worker.close()


def test_assignment_carries_the_dish_a_version_reads_within():
    coverage = {
        "kind": "dish",
        "circle": {"x": 500.0, "y": 400.0, "radius": 300.0},
        "margin": 0.15,
    }
    framed = Assignment.from_document({**DOCUMENT, "coverage": coverage})
    assert framed.coverage is not None
    assert framed.coverage.to_dict() == coverage
    assert Assignment.from_document(DOCUMENT).coverage is None
    with pytest.raises(ValueError, match="assignment.coverage"):
        Assignment.from_document({**DOCUMENT, "coverage": {"kind": "dish"}})


def test_worker_refusal_propagates_without_failing_the_attempt():
    server = Workbench()
    client = server.client()

    def refuse(_check):
        raise WorkerSuspendedError("account suspended")

    process = Process(refuse)
    try:
        with pytest.raises(WorkerSuspendedError, match="account suspended"):
            InferenceRunner(client, process).run_once(threading.Event())  # type: ignore[arg-type]
        assert not any(r.url.path.endswith("/fail") for r in server.calls)
        assert not any(r.method == "PUT" for r in server.calls)
    finally:
        client.worker.close()


def test_outbound_failure_is_validated_before_any_network_request():
    server = Workbench()
    client = server.client()
    try:
        with pytest.raises(ValueError, match="inference-failure.code.*shared contract"):
            client.fail(
                Assignment.from_document(DOCUMENT),
                "not_a_valid_code",
                "bad failure",
                time.monotonic() + 10,
            )
        assert [r.url.path for r in server.calls] == ["/api/worker/heartbeat"]
    finally:
        client.worker.close()
