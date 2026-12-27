from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx

from seedctl.contracts.protocol import WORKER_PROTOCOL, WORKER_PROTOCOL_HEADER
from seedctl.io.http import authorized_client, error_message

RETRYABLE_STATUS_CODES = frozenset({408, 429, 500, 502, 503, 504})


@dataclass(frozen=True)
class WorkerConnection:
    server_url: str
    token: str


class WorkerRefusedError(Exception):
    """Terminal server refusal that exits the worker rather than retrying."""


class WorkerNotEnrolledError(WorkerRefusedError):
    def __init__(self) -> None:
        super().__init__(
            "the workbench does not recognize this worker's token; enroll the "
            "worker on the Workers page and set it up again with the token it shows"
        )


class WorkerSuspendedError(WorkerRefusedError):
    pass


class WorkerProtocolError(WorkerRefusedError):
    pass


_REFUSALS: dict[int, type[WorkerRefusedError]] = {
    403: WorkerSuspendedError,
    426: WorkerProtocolError,
}


class WorkerHttpClient:
    def __init__(
        self,
        connection: WorkerConnection,
        *,
        timeout: float = 120.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._client = authorized_client(
            connection.server_url,
            connection.token,
            timeout=timeout,
            transport=transport,
        )
        self._client.headers[WORKER_PROTOCOL_HEADER] = str(WORKER_PROTOCOL)

    def close(self) -> None:
        self._client.close()

    def request(
        self,
        method: str,
        url: str,
        *,
        deadline: float | None = None,
        cancelled: Callable[[], bool] | None = None,
        **kwargs: Any,
    ) -> httpx.Response:
        attempt = 0
        while True:
            if cancelled is not None and cancelled():
                raise httpx.TimeoutException("Request cancelled")
            try:
                if deadline is None and cancelled is None:
                    response = self._client.request(method, url, **kwargs)
                else:
                    if deadline is None:
                        timeout = 5.0
                    else:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise httpx.TimeoutException("Request deadline exceeded")
                        timeout = min(5.0, remaining)
                    bounded = {**kwargs, "timeout": timeout}
                    with self._client.stream(method, url, **bounded) as stream:
                        chunks = []
                        for chunk in stream.iter_bytes():
                            if cancelled is not None and cancelled():
                                raise httpx.TimeoutException("Request cancelled")
                            if deadline is not None and time.monotonic() >= deadline:
                                raise httpx.TimeoutException(
                                    "Response deadline exceeded"
                                )
                            chunks.append(chunk)
                        response = httpx.Response(
                            stream.status_code,
                            headers=[
                                (key, value)
                                for key, value in stream.headers.multi_items()
                                if key.lower()
                                not in {"content-encoding", "content-length"}
                            ],
                            content=b"".join(chunks),
                            request=stream.request,
                        )
                    if cancelled is not None and cancelled():
                        raise httpx.TimeoutException("Request cancelled")
                    if deadline is not None and time.monotonic() >= deadline:
                        raise httpx.TimeoutException("Request deadline exceeded")
            except httpx.TransportError:
                if attempt == 2 or (cancelled is not None and cancelled()):
                    raise
            else:
                if response.status_code == 401:
                    response.close()
                    raise WorkerNotEnrolledError
                if response.status_code in _REFUSALS:
                    refusal = error_message(response)
                    response.close()
                    raise _REFUSALS[response.status_code](refusal)
                if response.status_code not in RETRYABLE_STATUS_CODES or attempt == 2:
                    return response
                response.close()
            if cancelled is not None and cancelled():
                raise httpx.TimeoutException("Request cancelled")
            delay = 0.5 * 2**attempt
            if deadline is not None:
                delay = min(delay, max(0, deadline - time.monotonic()))
            time.sleep(delay)
            attempt += 1
