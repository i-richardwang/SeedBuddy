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
from seedctl.contracts.validation import outbound
from seedctl.detectors.contract import RuntimeDescriptor
from seedctl.detectors.ultralytics.detector import ultralytics_runtime_descriptor
from seedctl.detectors.ultralytics.hardware import (
    WorkerHardware,
    detect_worker_hardware,
)
from seedctl.io.http import error_message, require_success
from seedctl.worker.connection import (
    WorkerConnection,
    WorkerHttpClient,
)

DEFAULT_POLL_SECONDS = 5.0
LEASE_REFRESH_SECONDS = 30.0
LEASE_RETRY_SECONDS = 210.0
LEASE_REQUEST_SECONDS = 8.0
INITIAL_BACKOFF = 1.0


class LeaseLostError(RuntimeError):
    pass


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
            "hardware": outbound("worker-hardware", self.hardware.to_dict()),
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

    def lease_headers(self, attempt: int) -> dict[str, str]:
        return {WORKER_ATTEMPT_HEADER: str(attempt)}

    def heartbeat(self, *, deadline: float | None = None) -> None:
        response = self.request(
            "POST",
            "api/worker/heartbeat",
            json=self.session.heartbeat(),
            deadline=deadline,
        )
        self.require_current_session(response)

    @staticmethod
    def require_current_session(response: httpx.Response) -> None:
        if response.status_code == 409:
            raise LeaseLostError(error_message(response))
        require_success(response)


@contextmanager
def keep_lease(
    client: WorkerClient,
    renew: Callable[[], None],
    *,
    cancelled: Callable[[], bool],
) -> Iterator[Callable[[], bool]]:
    closed = threading.Event()
    error: Exception | None = None

    def retry(operation: Callable[[], None]) -> None:
        deadline = time.monotonic() + LEASE_RETRY_SECONDS
        delay = INITIAL_BACKOFF
        while not closed.is_set():
            try:
                operation()
                return
            except (httpx.TransportError, httpx.HTTPStatusError) as failure:
                if (
                    isinstance(failure, httpx.HTTPStatusError)
                    and not failure.response.is_server_error
                ):
                    raise
                until = time.monotonic() + delay
                if until >= deadline:
                    raise
                while (remaining := until - time.monotonic()) > 0:
                    if closed.wait(min(remaining, 0.25)):
                        return
                    if cancelled():
                        raise LeaseLostError(
                            "Worker stopped during lease renewal"
                        ) from failure
                delay = min(delay * 2, 30)

    retry(renew)

    def renew_and_heartbeat() -> None:
        # Renew again after a heartbeat blip so a recovered cycle always starts a fresh lease.
        renew()
        if not closed.is_set():
            client.heartbeat(deadline=time.monotonic() + LEASE_REQUEST_SECONDS)

    def refresh() -> None:
        nonlocal error
        while not closed.wait(LEASE_REFRESH_SECONDS):
            try:
                retry(renew_and_heartbeat)
            except Exception as failure:  # noqa: BLE001
                error = failure
                return

    thread = threading.Thread(target=refresh, name="worker-lease", daemon=True)
    thread.start()
    try:
        yield lambda: error is not None or cancelled()
    finally:
        closed.set()
        thread.join()
        if error is not None:
            raise LeaseLostError("Lease refresh failed") from error
