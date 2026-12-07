from __future__ import annotations

import json
from unittest.mock import Mock

import httpx
import pytest
from conftest import model_bundle, write_manifest

from seedctl.cli import main
from seedctl.detectors.ultralytics import YoloTrainingResult
from seedctl.models.bundle import (
    read_bundle,
    training_bundle,
    validate_bundle,
    write_bundle,
)
from seedctl.models.client import WorkbenchClient


def test_bundle_preserves_weights_and_rejects_corruption_and_unknown_inference_modes(
    tmp_path,
    recipe,
):
    weights = tmp_path / "last.pt"
    weights.write_bytes(b"trained once")
    document = model_bundle(weights, recipe)
    target = write_bundle(weights, document, tmp_path / "bundle")
    actual, copied = read_bundle(target)
    assert actual == document
    assert copied.read_bytes() == weights.read_bytes()
    copied.write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="digest or size"):
        read_bundle(target)
    document["inference"]["area"] = "tiled"
    with pytest.raises(ValueError, match="inference.area.*image"):
        validate_bundle(document, weights)


def test_selected_epoch_must_belong_to_the_recipe(tmp_path, recipe):
    weights = tmp_path / "best.pt"
    weights.write_bytes(b"selected weights")
    document = model_bundle(weights, recipe)
    document["provenance"]["selectedEpoch"] = recipe["parameters"]["epochs"] + 1
    with pytest.raises(ValueError, match="Selected epoch exceeds"):
        validate_bundle(document, weights)


def test_import_only_prepares_uploads_and_registers_and_can_be_retried(
    tmp_path, monkeypatch, recipe
):
    weights = tmp_path / "last.pt"
    weights.write_bytes(b"trained once")
    document = model_bundle(weights, recipe)
    operations = []
    uploaded = []

    def handle(request):
        assert request.headers["Authorization"] == "Bearer secret"
        assert request.url.host == "workbench.example"
        if request.method == "PUT":
            assert request.url.path == "/api/agent/model-uploads/upload-123/weights"
            uploaded.append(request.content)
            return httpx.Response(200)
        operations.append(request.url.path.rsplit("/", 1)[-1])
        result = (
            {"uploadId": "upload-123", "uploadPath": "https://untrusted.example/leak"}
            if operations[-1] == "prepare-model-upload"
            else {"id": "version-123"}
        )
        return httpx.Response(200, json={"result": result})

    from seedctl.io.http import authorized_client
    from seedctl.models import client as client_module

    def connected(server, token, **options):
        return authorized_client(
            server, token, transport=httpx.MockTransport(handle), **options
        )

    monkeypatch.setattr(client_module, "authorized_client", connected)
    client = WorkbenchClient("https://workbench.example", "secret")
    assert client.import_bundle(document, weights, "seed") == {"id": "version-123"}
    assert client.import_bundle(document, weights, "seed") == {"id": "version-123"}
    assert operations == ["prepare-model-upload", "register-model-upload"] * 2
    assert uploaded == [b"trained once"] * 2


def test_cli_routes_remote_training_and_version_selection_to_shared_operations(
    tmp_path, monkeypatch, capsys, recipe
):
    operations = []
    monkeypatch.setenv("SEEDBUDDY_SERVER_URL", "https://workbench.example")
    monkeypatch.setenv("SEEDBUDDY_API_KEY", "secret")

    def call(self, name, args):
        operations.append((name, args))
        return {"id": "result"}

    monkeypatch.setattr(WorkbenchClient, "call", call)
    spec = tmp_path / "spec.json"
    spec.write_text(json.dumps({"model": "seed", "recipe": recipe}))
    assert (
        main(["training", "start", "--spec", str(spec), "--worker", "local-gpu"]) == 0
    )
    assert operations[-1] == (
        "start-training-run",
        {"model": "seed", "recipe": recipe, "targetWorkerId": "local-gpu"},
    )
    tags = ["0a77fb5e-578b-4d64-b160-f9a729557b3d"]
    spec.write_text(json.dumps({"model": "seed", "tagIds": tags, "recipe": recipe}))
    assert main(["training", "start", "--spec", str(spec)]) == 0
    assert operations[-1][1]["tagIds"] == tags
    assert main(["training", "workers"]) == 0
    assert operations[-1] == ("list-training-workers", {})
    assert main(["models", "use", "--model", "seed", "--version", "version-123"]) == 0
    assert operations[-1] == (
        "use-model-version",
        {"model": "seed", "version": "version-123"},
    )
    assert (
        main(
            [
                "training",
                "resume",
                "train-id",
                "--model",
                "seed",
                "--attempt",
                "2",
                "--worker",
                "other",
            ]
        )
        == 0
    )
    assert operations[-1][1]["control"] == {
        "action": "resume",
        "targetWorkerId": "other",
        "restart": False,
    }


def test_local_training_produces_a_portable_bundle_once_and_refuses_changed_resume_inputs(
    tmp_path, monkeypatch, recipe
):
    from types import SimpleNamespace

    from seedctl.cli import training

    spec = tmp_path / "training.json"
    spec.write_text(json.dumps({"model": "local", "tag": "Spring", "recipe": recipe}))
    write_manifest(tmp_path, "local", [], classes=["seed"], tag="Spring")

    def export(_annotations, _classes, _root, destination, **_options):
        destination.mkdir(parents=True, exist_ok=True)
        (destination / "dataset.yaml").write_text("train: images/train")
        (destination / "manifest.json").write_text(
            json.dumps(
                {
                    "class_names": ["seed"],
                    "area": "image",
                    "images": [
                        {"digest": value * 64, "split": split}
                        for value, split in [
                            ("b", "train"),
                            ("c", "val"),
                            ("a", "train"),
                        ]
                    ],
                }
            )
        )
        return destination / "dataset.yaml"

    monkeypatch.setattr(training, "prepare_yolo_dataset", export)
    calls = []

    def train(_dataset, output, **options):
        calls.append(options)
        output.mkdir(exist_ok=True)
        (output / "epochs.jsonl").write_text('{"epoch":1,"fitness":0.2}\n')
        weights = output / "best.pt"
        weights.write_bytes(b"trained once")
        metadata = model_bundle(weights, recipe)
        summary = output / "inference.json"
        summary.write_text(
            json.dumps(
                {
                    "inference": {
                        k: v
                        for k, v in metadata["inference"].items()
                        if k not in {"mode", "iou"}
                    }
                    | {"ready": True},
                    "training": recipe,
                    "validation": metadata["validation"],
                }
            )
        )
        return SimpleNamespace(
            best_weights=weights,
            summary=summary,
            context={
                "codeRevision": "sha256:" + "a" * 64,
                "effectiveParameters": recipe["parameters"],
            },
        )

    monkeypatch.setattr(training, "train_yolo_detector", train)
    output = tmp_path / "run"
    args = [
        "training",
        "local",
        "--spec",
        str(spec),
        "--output",
        str(output),
        "--data-root",
        str(tmp_path),
    ]
    assert main(args) == 0
    document, weights = read_bundle(output / "bundle")
    history = json.loads((output / "bundle/history.json").read_text())
    assert history["epochs"] == [{"epoch": 1, "fitness": 0.2}]
    assert history["runId"] == json.loads((output / "record.json").read_text())["runId"]
    assert document["classes"] == ["seed"]
    assert document["provenance"]["corpus"]["trainDigests"] == ["a" * 64, "b" * 64]
    assert document["provenance"]["corpus"]["fingerprint"] is not None
    assert document["provenance"]["codeRevision"] == "sha256:" + "a" * 64
    assert document["provenance"]["effectiveParameters"] == recipe["parameters"]
    assert weights.read_bytes() == b"trained once"
    assert main(args) == 2
    record_path = output / "record.json"
    record = json.loads(record_path.read_text())
    assert record["corpus"] == document["provenance"]["corpus"]
    (output / "bundle").rename(output / "first-bundle")
    assert main(args + ["--resume"]) == 0
    resumed, _ = read_bundle(output / "bundle")
    assert resumed["provenance"]["corpus"] == record["corpus"]
    assert (
        json.loads((output / "bundle/history.json").read_text())["runId"]
        == record["runId"]
    )
    recipe["parameters"]["epochs"] += 1
    spec.write_text(json.dumps({"model": "local", "tag": "Spring", "recipe": recipe}))
    assert main(args + ["--resume"]) == 2
    assert len(calls) == 2


@pytest.mark.parametrize("size", [2560, 3072, 4608, 6144])
def test_high_resolution_bundle_roundtrips(tmp_path, size, recipe):
    weights = tmp_path / "last.pt"
    weights.write_bytes(b"high resolution weights")
    document = model_bundle(weights, recipe)
    document["training"]["parameters"]["imgsz"] = size
    document["inference"]["imageSize"] = size
    target = write_bundle(weights, document, tmp_path / "bundle")
    assert read_bundle(target)[0] == document
    document["training"]["parameters"]["imgsz"] = 6176
    with pytest.raises(ValueError, match="imgsz"):
        validate_bundle(document, weights)


def test_training_bundle_refuses_unusable_validation(tmp_path):
    summary = tmp_path / "inference.json"
    summary.write_text(json.dumps({"inference": {"ready": False}}))
    with pytest.raises(ValueError, match="usable validation"):
        training_bundle(
            YoloTrainingResult(tmp_path / "best.pt", summary, {}),
            ["seed"],
            {},
            area="image",
        )


@pytest.mark.parametrize("invalid_structure", [False, True])
def test_pack_validates_before_runtime_and_never_publishes_a_rejected_bundle(
    tmp_path, monkeypatch, recipe, invalid_structure
):
    from seedctl.cli import models
    from seedctl.contracts import validation

    weights = tmp_path / "weights.pt"
    weights.write_bytes(b"weights")
    document = model_bundle(weights, recipe)
    if invalid_structure:
        document["classes"] = ["seed", "seed"]
    metadata = tmp_path / "metadata.json"
    metadata.write_text(json.dumps(document))
    target = tmp_path / "bundle"
    checked = []
    runtime_calls = []
    validator = validation._validator

    def track(name):
        checked.append(name)
        return validator(name)

    def reject(document, source):
        runtime_calls.append(source)
        raise ValueError("Weights declare different classes")

    monkeypatch.setattr(validation, "_validator", track)
    monkeypatch.setattr(models, "_verify_runtime", reject)
    assert (
        main(
            [
                "models",
                "pack",
                "--weights",
                str(weights),
                "--metadata",
                str(metadata),
                "--output",
                str(target),
            ]
        )
        == 2
    )
    assert checked == ["model-bundle"]
    assert runtime_calls == ([] if invalid_structure else [weights])
    assert not target.exists()


def test_remote_training_rejects_invalid_recipe_before_send(
    tmp_path, monkeypatch, recipe
):
    monkeypatch.setenv("SEEDBUDDY_SERVER_URL", "https://workbench.example")
    monkeypatch.setenv("SEEDBUDDY_API_KEY", "secret")
    calls = []
    monkeypatch.setattr(WorkbenchClient, "call", lambda *args: calls.append(args))
    recipe["parameters"]["epochs"] = 0
    spec = tmp_path / "spec.json"
    spec.write_text(json.dumps({"model": "seed", "recipe": recipe}))
    assert main(["training", "start", "--spec", str(spec)]) == 2
    assert calls == []


@pytest.mark.parametrize(
    "arguments",
    [["start", "--data-root", "data"], ["local", "--worker", "other"], ["local"]],
)
def test_training_commands_enforce_their_options(arguments):
    with pytest.raises(SystemExit) as caught:
        main(["training", *arguments, "--spec", "absent.json"])
    assert caught.value.code == 2


def test_training_bundle_uses_result_context_and_one_metric_source(tmp_path, recipe):
    from seedctl.models.bundle import training_provenance

    weights = tmp_path / "weights.pt"
    weights.write_bytes(b"trained")
    template = model_bundle(weights, recipe)
    summary = tmp_path / "publication.json"
    summary.write_text(
        json.dumps(
            {
                "inference": {
                    key: value
                    for key, value in template["inference"].items()
                    if key not in {"mode", "iou"}
                }
                | {"ready": True},
                "training": recipe,
                "validation": template["validation"],
            }
        )
    )
    context = {"codeRevision": "supplied revision", "effectiveParameters": {"batch": 2}}
    result = YoloTrainingResult(weights, summary, context)
    provenance = training_provenance(
        fingerprint=None,
        snapshot_id="snapshot-one",
        corpus_description="dataset",
    )
    document = training_bundle(result, ["seed"], provenance, area="dish")
    assert document["inference"]["area"] == "dish"
    assert document["provenance"]["codeRevision"] == "supplied revision"
    assert document["provenance"]["effectiveParameters"] == {"batch": 2}
    assert "evaluation" not in document["provenance"]
    assert document["validation"] == template["validation"]


def test_training_import_declares_the_saved_run_then_appends_by_identity(
    tmp_path, monkeypatch, recipe
):
    workbench = Mock()
    workbench.call.return_value = {"runId": "trial-1"}
    monkeypatch.setattr("seedctl.cli.training.client", lambda _: workbench)
    spec = {
        "runId": "trial-1",
        "recipe": recipe,
        "corpus": {
            "description": "Greenhouse images",
            "fingerprint": None,
            "snapshotId": None,
        },
    }
    path = tmp_path / "record.json"
    path.write_text(json.dumps(spec))
    epochs = tmp_path / "epochs.jsonl"
    epochs.write_text('{"epoch":1,"recall":0}\n')
    command = ["training", "import", "--model", "detector", "--epochs", str(epochs)]
    assert main([*command, "--spec", str(path)]) == 0
    inputs = {
        "recipe": recipe,
        "corpus": spec["corpus"],
    }
    payload = {"model": "detector", "epochs": [{"epoch": 1, "recall": 0}]}
    workbench.call.assert_called_with(
        "import-training-record",
        {**payload, "target": {"kind": "record", "runId": "trial-1", "inputs": inputs}},
    )
    assert main([*command, "--run-id", "trial-1"]) == 0
    workbench.call.assert_called_with(
        "import-training-record",
        {**payload, "target": {"kind": "record", "runId": "trial-1"}},
    )
