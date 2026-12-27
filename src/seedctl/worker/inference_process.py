from __future__ import annotations

import multiprocessing
import queue
import time
from collections.abc import Callable
from functools import partial

import httpx
from PIL import UnidentifiedImageError
from PIL.Image import DecompressionBombError

from seedctl.detectors.contract import DetectionProducer
from seedctl.io.image_io import InvalidImageError
from seedctl.worker.connection import (
    WorkerNotEnrolledError,
    WorkerProtocolError,
    WorkerRefusedError,
    WorkerSuspendedError,
)
from seedctl.worker.images import ImageCache
from seedctl.worker.inference_protocol import Assignment, InferenceClient
from seedctl.worker.model_store import ModelStore
from seedctl.worker.process import (
    Connection,
    ExecutionProcess,
    ProcessScope,
    read_events,
)
from seedctl.worker.session import WorkerClient, WorkerSession, WorkerSettings


class InferenceExecutionError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _refusal_kind(error: WorkerRefusedError) -> str:
    if isinstance(error, WorkerNotEnrolledError):
        return "unenrolled"
    if isinstance(error, WorkerSuspendedError):
        return "suspended"
    if isinstance(error, WorkerProtocolError):
        return "incompatible"
    return "refused"


def _refusal_error(kind: str, message: str) -> WorkerRefusedError:
    if kind == "unenrolled":
        return WorkerNotEnrolledError()
    if kind == "suspended":
        return WorkerSuspendedError(message)
    if kind == "incompatible":
        return WorkerProtocolError(message)
    return WorkerRefusedError(message)


def _error_code(error: Exception) -> str:
    if isinstance(
        error, (InvalidImageError, UnidentifiedImageError, DecompressionBombError)
    ):
        return "invalid_input"
    if isinstance(error, (httpx.HTTPError, OSError)):
        return "transport"
    return "execution"


def _execute(
    connection: Connection, settings: WorkerSettings, session: WorkerSession
) -> None:
    worker = WorkerClient(settings.connection, session)
    client = InferenceClient(worker)
    models = ModelStore(client, settings.work_dir, settings.device)
    images = ImageCache(settings.work_dir / "images")
    try:
        while True:
            assignment, timeout = connection.recv()
            # Re-anchor the timeout locally; child and parent monotonic epochs may differ.
            deadline = time.monotonic() + max(0.0, timeout)
            try:
                image = images.fetch(
                    assignment.image, partial(client.download, deadline=deadline)
                )
                detector = models.load(assignment.manifest, deadline)
                producer = DetectionProducer(
                    assignment.version_id, detector.artifact_digest, detector.runtime
                )
                image_path = image.result()
                result = detector.predict(
                    image_path, assignment.image, producer, assignment.coverage
                )
                result.require_image(assignment.image)
                connection.send(("result", result.to_dict()))
            except WorkerRefusedError as error:
                connection.send(
                    (
                        "refused",
                        {
                            "kind": _refusal_kind(error),
                            "message": str(error) or type(error).__name__,
                        },
                    )
                )
            except Exception as error:  # noqa: BLE001 - errors cross the process boundary
                connection.send(
                    (
                        "error",
                        {
                            "code": _error_code(error),
                            "message": str(error) or type(error).__name__,
                        },
                    )
                )
            finally:
                images.release(assignment.image)
    except (EOFError, BrokenPipeError):
        pass
    finally:
        connection.close()
        images.close()
        models.unload()
        worker.close()


class InferenceProcess:
    def __init__(
        self,
        settings: WorkerSettings,
        session: WorkerSession,
        processes: ProcessScope,
    ) -> None:
        self.settings = settings
        self.session = session
        self._scope = processes
        self._process: ExecutionProcess | None = None
        self._connection: Connection | None = None

    def _start(self) -> Connection:
        if self._connection is not None:
            return self._connection
        context = multiprocessing.get_context("spawn")
        parent, child = context.Pipe()
        try:
            process = self._scope.start(
                _execute,
                (child, self.settings, self.session),
                name="seedbuddy-inference",
            )
        except BaseException:
            parent.close()
            raise
        finally:
            child.close()
        self._process = process
        self._connection = parent
        return parent

    def run(
        self, assignment: Assignment, deadline: float, check: Callable[[], None]
    ) -> dict[str, object]:
        check()
        connection = self._start()
        process = self._process
        assert process is not None
        timeout = max(0.0, deadline - time.monotonic())
        replies, reader = read_events(connection, (assignment, timeout))
        try:
            while True:
                check()
                try:
                    kind, value = replies.get(timeout=0.1)
                except queue.Empty:
                    if not process.is_alive():
                        raise InferenceExecutionError(
                            "execution",
                            f"Inference process exited with code {process.exitcode}",
                        )
                    continue
                check()
                if kind == "result":
                    return value
                if kind == "refused":
                    raise _refusal_error(value["kind"], value["message"])
                if kind == "error":
                    raise InferenceExecutionError(value["code"], value["message"])
                raise InferenceExecutionError(
                    "execution", "Inference process disconnected"
                )
        except BaseException:
            self.close()
            raise
        finally:
            reader.join(timeout=2)

    def close(self) -> None:
        process, connection = self._process, self._connection
        self._process = self._connection = None
        if connection is not None:
            connection.close()
        if process is None:
            return
        self._scope.close_execution(process)
