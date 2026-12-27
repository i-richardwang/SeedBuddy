from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import httpx

from seedctl.contracts.identifiers import WORKER_DEVICE
from seedctl.contracts.protocol import WORKER_ATTEMPT_HEADER, WORKER_SESSION_HEADER
from seedctl.contracts.validation import outbound, validate_wire_contract
from seedctl.detectors.contract import RuntimeDescriptor
from seedctl.detectors.ultralytics.detector import ultralytics_runtime_descriptor
from seedctl.detectors.ultralytics.hardware import (
    WorkerHardware,
    detect_worker_hardware,
)
from seedctl.io.http import error_message, require_success
from seedctl.worker.connection import (
    RETRYABLE_STATUS_CODES,
    WorkerConnection,
    WorkerHttpClient,
    WorkerRefusedError,
)

DEFAULT_POLL_SECONDS = 5.0
HEARTBEAT_SECONDS = 20.0
HEARTBEAT_REQUEST_SECONDS = 8.0
INITIAL_BACKOFF = 1.0
MAX_BACKOFF = 15.0


class LeaseLostError(RuntimeError):
    """The workbench no longer counts this session, or its current work, as ours."""


class SessionSupersededError(LeaseLostError):
    """Another worker session superseded this session's frozen identity on heartbeat."""


def timestamp(value: str) -> float:
    return datetime.fromisoformat(value).timestamp()


@dataclass(frozen=True)
class WorkerSettings:
    server_url: str
    token: str
    work_dir: Path
    poll_seconds: float
    device: str | None

    def __post_init__(self) -> None:
        if not self.server_url.startswith(("http://", "https://")):
            raise ValueError("worker server URL must use http or https")
        if not self.token:
            raise ValueError("worker token is required")
        if self.poll_seconds <= 0:
            raise ValueError("poll interval must be positive")
        if self.device is not None and not WORKER_DEVICE.fullmatch(self.device):
            raise ValueError("device must be cpu, mps, cuda, or cuda:<index>")

    @property
    def connection(self) -> WorkerConnection:
        return WorkerConnection(server_url=self.server_url, token=self.token)


@dataclass(frozen=True)
class WorkerSession:
    session_id: str
    started_at: str
    runtime: RuntimeDescriptor
    hardware: WorkerHardware

    @classmethod
    def create(cls, device: str | None = None) -> WorkerSession:
        return cls(
            f"session-{uuid4()}",
            datetime.now(UTC).isoformat(),
            ultralytics_runtime_descriptor(),
            detect_worker_hardware(device),
        )

    def heartbeat(self) -> dict[str, object]:
        return {
            "startedAt": self.started_at,
            "runtime": self.runtime.to_dict(),
            "hardware": self.hardware.to_dict(),
        }


class WorkerClient(WorkerHttpClient):
    def __init__(
        self,
        connection: WorkerConnection,
        session: WorkerSession,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.session = session
        super().__init__(
            connection,
            transport=transport,
        )
        self._client.headers[WORKER_SESSION_HEADER] = session.session_id
        # Local monotonic times: when the last accepted heartbeat left and its lease ends.
        self.beat_at = self.lease_until = float("-inf")

    def attempt_headers(self, attempt: int) -> dict[str, str]:
        return {WORKER_ATTEMPT_HEADER: str(attempt)}

    def heartbeat(
        self, work: dict[str, object] | None = None, *, deadline: float | None = None
    ) -> None:
        """Renew the session's lease, and raise LeaseLostError if it no longer holds `work`."""
        sent_at = time.monotonic()
        report = self.session.heartbeat()
        if work is not None:
            report["activeWork"] = work
        response = self.request(
            "POST",
            "api/worker/heartbeat",
            json=outbound("worker-heartbeat", report),
            deadline=deadline,
        )
        if response.status_code == 409:
            raise SessionSupersededError(error_message(response))
        self.require_current_session(response)
        receipt = response.json()
        validate_wire_contract("worker-heartbeat-receipt", receipt, "heartbeat")
        if work is not None and not receipt["activeWorkHeld"]:
            raise LeaseLostError("The workbench stopped or reassigned this work")
        # Only the lease's length crosses machines, so clock skew does not matter.
        self.beat_at = sent_at
        self.lease_until = (
            sent_at
            + timestamp(receipt["leaseExpiresAt"])
            - timestamp(receipt["serverTime"])
        )

    @staticmethod
    def require_current_session(response: httpx.Response) -> None:
        if response.status_code == 409:
            raise LeaseLostError(error_message(response))
        require_success(response)


@contextmanager
def keep_work(
    client: WorkerClient, work: dict[str, object]
) -> Iterator[Callable[[], bool]]:
    """Heartbeat for `work` while the body runs, and yield a check for having lost it.

    Retry transient failures until the session lease lapses. A completed write can release
    its own slot, so only interrupted work raises LeaseLostError. A permanent refusal ends
    the worker even if the last write succeeded.
    """
    closed = threading.Event()
    loss: Exception | None = None

    def beat() -> None:
        nonlocal loss
        pause = client.beat_at + HEARTBEAT_SECONDS - time.monotonic()
        backoff = INITIAL_BACKOFF
        while not closed.wait(max(0.0, pause)):
            now = time.monotonic()
            try:
                if now >= client.lease_until:
                    raise LeaseLostError("The session lease lapsed without a heartbeat")
                client.heartbeat(
                    work,
                    deadline=min(now + HEARTBEAT_REQUEST_SECONDS, client.lease_until),
                )
            except Exception as failure:  # noqa: BLE001 - reported by the working thread
                if not _is_transient(failure):
                    loss = failure
                    return
                pause = min(backoff, client.lease_until - time.monotonic())
                backoff = min(backoff * 2, MAX_BACKOFF)
            else:
                pause = HEARTBEAT_SECONDS
                backoff = INITIAL_BACKOFF

    thread = threading.Thread(target=beat, name="worker-heartbeat", daemon=True)
    thread.start()
    try:
        try:
            yield lambda: loss is not None
        finally:
            closed.set()
            thread.join()
    except (WorkerRefusedError, SessionSupersededError):
        raise
    except Exception:
        if isinstance(loss, (WorkerRefusedError, SessionSupersededError)):
            raise loss
        if loss is not None:
            raise LeaseLostError(str(loss)) from loss
        raise
    if isinstance(loss, (WorkerRefusedError, SessionSupersededError)):
        raise loss


def _is_transient(failure: Exception) -> bool:
    if isinstance(failure, httpx.HTTPStatusError):
        return failure.response.status_code in RETRYABLE_STATUS_CODES
    return isinstance(failure, httpx.TransportError)
