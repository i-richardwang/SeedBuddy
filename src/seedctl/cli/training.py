from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from statistics import median
from typing import Any
from uuid import uuid4

from seedctl.cli.connection import client, connection_options
from seedctl.cli.output import json_output
from seedctl.contracts.validation import outbound
from seedctl.corpus.manifest import load_scoped_corpus_manifest
from seedctl.detectors.ultralytics import train_yolo_detector
from seedctl.detectors.ultralytics.dataset import dataset_window, prepare_yolo_dataset
from seedctl.io.files import write_text_atomically
from seedctl.models.bundle import training_bundle, training_provenance, write_bundle
from seedctl.training.history import read_epochs
from seedctl.training.recipe import (
    DEFAULT_PRESET,
    PRESET_IDS,
    TrainingRecipe,
    compile_training_recipe,
)


def _training_spec(args: argparse.Namespace) -> dict[str, Any]:
    tag_field = "tag" if args.training_command == "local" else "tagIds"
    if args.model is not None:
        spec = {"model": args.model, "preset": args.preset or DEFAULT_PRESET}
        if args.tags is not None:
            spec[tag_field] = args.tags
        return spec
    if args.preset is not None or args.tags is not None:
        raise ValueError("--preset and tag options require --model")
    spec = json.loads(args.spec.read_text(encoding="utf-8"))
    required = {"model", "recipe"}
    allowed = required | {tag_field}
    if not isinstance(spec, dict) or not required <= spec.keys() <= allowed:
        raise ValueError(f"Training spec requires {', '.join(sorted(required))}")
    if not isinstance(spec["model"], str) or not spec["model"]:
        raise ValueError("Training spec requires a model ID")
    if "tag" in spec and not isinstance(spec["tag"], str):
        raise ValueError("Local training tag must be a tag name")
    if "tagIds" in spec and not (
        isinstance(spec["tagIds"], list)
        and all(isinstance(tag, str) for tag in spec["tagIds"])
    ):
        raise ValueError("Training tags must be a list of tag IDs")
    spec["recipe"] = outbound("training-recipe", spec["recipe"])
    return spec


def _start(args: argparse.Namespace) -> int:
    spec = _training_spec(args)
    json_output(
        client(args).call("start-training-run", {**spec, "targetWorkerId": args.worker})
    )
    return 0


def _local(args: argparse.Namespace) -> int:
    spec = _training_spec(args)
    output = Path(args.output).resolve()
    data_root = args.data_root or Path("data")
    manifest = load_scoped_corpus_manifest(data_root, spec["model"], spec.get("tag"))
    input_path = output / "input.json"
    corpus = manifest.to_dict()
    if args.resume:
        if not input_path.is_file():
            raise ValueError("Cannot resume without saved training inputs")
        saved = json.loads(input_path.read_text(encoding="utf-8"))
        saved_spec = saved.get("spec") if isinstance(saved, dict) else None
        if not isinstance(saved_spec, dict) or "recipe" not in saved_spec:
            raise ValueError("Saved training inputs lack a recipe")
        if "preset" in spec:
            spec["recipe"] = saved_spec["recipe"]
        if saved != {"spec": spec, "corpus": corpus}:
            raise ValueError("Resume inputs differ from the saved recipe or corpus")
    else:
        if output.exists():
            raise ValueError(
                "Training output exists; use --resume to continue its fixed inputs"
            )
        if "preset" in spec:
            windows = (
                dataset_window(image)
                for image in manifest.annotated
                if image.split == "train"
            )
            edges = [max(window.width, window.height) for window in windows]
            spec["recipe"] = compile_training_recipe(
                spec["preset"],
                train_images=len(edges),
                median_frame_long_edge=median(edges) if edges else None,
            ).to_dict()
    recipe = TrainingRecipe.from_document(spec["recipe"])
    identity = {"spec": spec, "corpus": corpus}
    if not args.resume:
        output.mkdir(parents=True)
        write_text_atomically(
            input_path, json.dumps(identity, sort_keys=True, separators=(",", ":"))
        )
    dataset = prepare_yolo_dataset(
        manifest.annotated,
        manifest.classes,
        data_root,
        output / "dataset",
        area=manifest.area,
    )
    exported = json.loads(
        dataset.with_name("manifest.json").read_text(encoding="utf-8")
    )
    fingerprint = hashlib.sha256(
        json.dumps(
            {"input": identity, "export": exported},
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
    ).hexdigest()
    provenance = training_provenance(
        fingerprint=fingerprint,
        snapshot_id=None,
        train_digests=[
            image["digest"] for image in exported["images"] if image["split"] == "train"
        ],
        corpus_description=f"Pulled corpus {manifest.model_id}"
        + (f" (tag {manifest.tag})" if manifest.tag is not None else ""),
    )
    record_path = output / "record.json"
    record = {"recipe": spec["recipe"], "corpus": provenance["corpus"]}
    if record_path.exists():
        saved = outbound(
            "training-record-spec",
            json.loads(record_path.read_text(encoding="utf-8")),
        )
        run_id = saved["runId"]
        if saved != {"runId": run_id, **record}:
            raise ValueError("Training record differs from the frozen inputs")
    else:
        run_id = f"train-{uuid4()}"
        write_text_atomically(
            record_path, json.dumps({"runId": run_id, **record}, indent=2) + "\n"
        )
    result = train_yolo_detector(
        dataset,
        output / "training",
        parameters=recipe.parameters,
        model=recipe.base_model_reference,
        model_digest=recipe.base_model_digest,
        runtime_version=recipe.runtime_version,
        device=args.device,
        resume_required=args.resume,
        on_epoch=lambda epoch: print(json.dumps(epoch.to_dict()), flush=True),
    )
    document = training_bundle(
        result, list(manifest.classes), provenance, area=exported["area"]
    )
    epochs = read_epochs(output / "training" / "epochs.jsonl")
    print(
        write_bundle(
            result.best_weights,
            document,
            output / "bundle",
            history={"runId": run_id, "epochs": epochs},
        )
    )
    return 0


def _import_history(args: argparse.Namespace) -> int:
    if args.version:
        target: dict[str, Any] = {"kind": "version", "versionId": args.version}
        if args.run_id:
            target["runId"] = args.run_id
        if args.selected_epoch is not None:
            target["selectedEpoch"] = args.selected_epoch
    else:
        if args.selected_epoch is not None:
            raise ValueError("--selected-epoch requires --version")
        target = {"kind": "record", "runId": args.run_id}
        if args.spec:
            spec = json.loads(args.spec.read_text(encoding="utf-8"))
            if not isinstance(spec, dict):
                raise ValueError("Training spec must be an object")
            if args.run_id and spec.get("runId", args.run_id) != args.run_id:
                raise ValueError("--run-id differs from the supplied record")
            spec.setdefault("runId", args.run_id)
            outbound("training-record-spec", spec)
            target.update(
                runId=spec["runId"],
                inputs={"recipe": spec["recipe"], "corpus": spec["corpus"]},
            )
        if not target["runId"]:
            raise ValueError("An independent training record requires a run ID")
    epochs = read_epochs(args.epochs) if args.epochs else []
    outbound("training-history", {"epochs": epochs})
    json_output(
        client(args).call(
            "import-training-record",
            {"model": args.model, "target": target, "epochs": epochs},
        )
    )
    return 0


def _remote(args: argparse.Namespace) -> int:
    if args.training_command == "workers":
        operation, arguments = "list-training-workers", {}
    elif args.training_command == "list":
        operation, arguments = "list-training-runs", {"model": args.model}
    elif args.training_command == "get":
        operation, arguments = "get-training-run", {"runId": args.run}
    else:
        control: dict[str, Any] = {"action": args.training_command}
        if args.training_command == "resume":
            control.update(targetWorkerId=args.worker, restart=args.restart)
        operation, arguments = (
            "control-training-run",
            {
                "model": args.model,
                "runId": args.run,
                "attempt": args.attempt,
                "control": control,
            },
        )
    json_output(client(args).call(operation, arguments))
    return 0


def _add_recipe_options(parser: argparse.ArgumentParser) -> None:
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--spec", type=Path, help="JSON specification with a complete training recipe"
    )
    source.add_argument("--model", help="Model ID for adaptive training")
    parser.add_argument(
        "--preset",
        choices=PRESET_IDS,
        help=f"Training preset (default: {DEFAULT_PRESET})",
    )


def add_training_commands(commands: Any) -> None:
    parser = commands.add_parser(
        "training", help="Run local training or control workbench training"
    )
    sub = parser.add_subparsers(dest="training_command", required=True)
    start = sub.add_parser("start", help="Queue a managed training run")
    _add_recipe_options(start)
    start.add_argument("--tag-id", dest="tags", metavar="ID", action="append")
    start.add_argument("--worker")
    connection_options(start)
    start.set_defaults(handler=_start)
    local = sub.add_parser("local", help="Train on a local corpus")
    _add_recipe_options(local)
    local.add_argument("--tag", dest="tags", metavar="NAME")
    local.add_argument("--output", required=True)
    local.add_argument("--data-root", type=Path)
    local.add_argument("--device")
    local.add_argument("--resume", action="store_true")
    local.set_defaults(handler=_local)
    history = sub.add_parser(
        "import", help="Record offline epochs without transferring weights"
    )
    history.add_argument("--model", required=True)
    history.add_argument("--epochs", type=Path)
    history.add_argument(
        "--selected-epoch", type=int, help="Known epoch of the delivered version"
    )
    history.add_argument("--run-id")
    source = history.add_mutually_exclusive_group()
    source.add_argument("--version", help="An existing imported version")
    source.add_argument(
        "--spec",
        type=Path,
        help="Training recipe and corpus provenance for an independent run",
    )
    connection_options(history)
    history.set_defaults(handler=_import_history)
    for name in ("workers", "list", "get", "pause", "cancel", "resume"):
        command = sub.add_parser(name)
        if name == "list":
            command.add_argument("--model", required=True)
        elif name != "workers":
            command.add_argument("run")
        if name in {"pause", "cancel", "resume"}:
            command.add_argument("--model", required=True)
            command.add_argument("--attempt", type=int, required=True)
        if name == "resume":
            command.add_argument("--worker")
            command.add_argument("--restart", action="store_true")
        connection_options(command)
        command.set_defaults(handler=_remote)
