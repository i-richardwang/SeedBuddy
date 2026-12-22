from __future__ import annotations

import logging
import threading
import time

import cv2
import httpx

from seedctl.worker.inference_process import InferenceExecutionError, InferenceProcess
from seedctl.worker.inference_protocol import InferenceClient
from seedctl.worker.session import LeaseLostError, keep_work, timestamp

WORKER_ERRORS = (OSError, ValueError, RuntimeError, cv2.error, httpx.HTTPError)
LOGGER = logging.getLogger(__name__)


class InferenceRunner:
    def __init__(self, client: InferenceClient, process: InferenceProcess) -> None:
        self.client = client
        self.process = process

    def close(self) -> None:
        self.process.close()

    def run_once(self, stopped: threading.Event) -> bool:
        claimed_at = time.monotonic()
        assignment = self.client.claim()
        if assignment is None:
            return False
        # Server durations map to a local monotonic clock; host clock skew is irrelevant.
        deadline = (
            claimed_at
            + timestamp(assignment.deadline_at)
            - timestamp(assignment.server_time)
        )
        LOGGER.info(
            "claimed %s with %s attempt %s",
            assignment.image,
            assignment.version_id,
            assignment.attempt,
        )

        def report_until() -> float:
            return min(deadline, self.client.worker.lease_until)

        try:
            with keep_work(self.client.worker, assignment.active_work) as lost:

                def check() -> None:
                    if stopped.is_set():
                        raise InferenceExecutionError(
                            "interrupted", "Worker is stopping"
                        )
                    if time.monotonic() >= deadline:
                        raise InferenceExecutionError(
                            "timeout", "Inference execution exceeded its deadline"
                        )
                    if lost():
                        raise LeaseLostError("Inference work was lost")

                result = self.process.run(assignment, deadline, check)
                check()
                self.client.put_result(assignment, result, report_until())
            LOGGER.info(
                "detected %s with %s attempt %s",
                assignment.image,
                assignment.version_id,
                assignment.attempt,
            )
        except InferenceExecutionError as error:
            self.process.close()
            if time.monotonic() < report_until():
                self.client.fail(assignment, error.code, str(error), report_until())
            LOGGER.error("inference attempt %s failed: %s", assignment.attempt, error)
        except WORKER_ERRORS as error:
            self.process.close()
            if (
                not isinstance(error, LeaseLostError)
                and time.monotonic() < report_until()
            ):
                try:
                    self.client.fail(
                        assignment,
                        "transport"
                        if isinstance(error, httpx.HTTPError)
                        else "execution",
                        str(error),
                        report_until(),
                    )
                except WORKER_ERRORS:
                    LOGGER.warning(
                        "could not report failure of attempt %s; the workbench will expire it",
                        assignment.attempt,
                    )
            raise
        return True
