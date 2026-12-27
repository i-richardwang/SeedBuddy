from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

from seedctl.contracts.coverage import ImageCoverage, decode_coverage
from seedctl.contracts.validation import outbound, validate_wire_contract
from seedctl.io.http import require_success
from seedctl.worker.model_store import ModelManifest
from seedctl.worker.session import WorkerClient, timestamp


@dataclass(frozen=True)
class Assignment:
    manifest: ModelManifest
    image: str
    coverage: ImageCoverage | None
    attempt: int
    deadline_at: str
    server_time: str

    @classmethod
    def from_document(cls, value: Any, context: str = "assignment") -> Assignment:
        validate_wire_contract("inference-assignment", value, context)
        return cls.decode(value, context)

    @classmethod
    def decode(cls, value: Any, context: str) -> Assignment:
        result = cls(
            ModelManifest.decode(value["manifest"], f"{context}.manifest"),
            value["image"],
            decode_coverage(value["coverage"], f"{context}.coverage"),
            value["attempt"],
            value["deadlineAt"],
            value["serverTime"],
        )
        if timestamp(result.server_time) >= timestamp(result.deadline_at):
            raise ValueError(f"{context} has an invalid execution deadline")
        return result

    @property
    def version_id(self) -> str:
        return self.manifest.model_version_id

    @property
    def active_work(self) -> dict[str, object]:
        return {
            "kind": "inference",
            "versionId": self.version_id,
            "digest": self.image,
            "attempt": self.attempt,
        }


class InferenceClient:
    def __init__(self, worker: WorkerClient) -> None:
        self.worker = worker

    def claim(self) -> Assignment | None:
        response = self.worker.request(
            "POST",
            "api/worker/inference/claim",
            deadline=time.monotonic() + 20,
        )
        require_success(response)
        assignment = response.json()["assignment"]
        return None if assignment is None else Assignment.from_document(assignment)

    def weights(self, version_id: str, deadline: float) -> bytes:
        response = self.worker.request(
            "GET",
            f"api/worker/inference/model-versions/{version_id}/weights",
            deadline=deadline,
        )
        require_success(response)
        return response.content

    def download(self, digest: str, deadline: float) -> bytes:
        response = self.worker.request(
            "GET", f"api/worker/inference/images/{digest}", deadline=deadline
        )
        require_success(response)
        return response.content

    def put_result(
        self, assignment: Assignment, document: dict[str, Any], deadline: float
    ) -> None:
        document = outbound("detection-result", document)
        response = self.worker.request(
            "PUT",
            f"api/worker/inference/results/{assignment.version_id}/{assignment.image}",
            headers=self.worker.attempt_headers(assignment.attempt),
            json=document,
            deadline=deadline,
        )
        self.worker.require_current_session(response)

    def fail(
        self, assignment: Assignment, code: str, message: str, deadline: float
    ) -> None:
        failure = outbound(
            "inference-failure",
            {"code": code, "message": message[:2000] or code},
        )
        response = self.worker.request(
            "POST",
            f"api/worker/inference/claims/{assignment.version_id}/{assignment.image}/fail",
            headers=self.worker.attempt_headers(assignment.attempt),
            json={"failure": failure},
            deadline=deadline,
        )
        self.worker.require_current_session(response)
