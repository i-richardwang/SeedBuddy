import json
from pathlib import Path

import pytest
from conftest import (
    annotation_document,
    encoded_image,
    manifest_entry,
    write_blob,
    write_manifest,
)

from seedctl.cli import main
from seedctl.corpus.manifest import manifest_path
from seedctl.io.image_io import CANONICAL_EXTENSION


def _pulled_corpus(data_root: Path, count: int = 1) -> list[str]:
    digests = [
        write_blob(data_root, encoded_image(variant=variant))
        for variant in range(count)
    ]
    write_manifest(data_root, "seeds", [manifest_entry(digest) for digest in digests])
    return digests


@pytest.mark.parametrize("command", ["pull", "push"])
def test_corpus_transfer_requires_server_and_token(
    command: str,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("SEEDBUDDY_SERVER_URL", raising=False)
    monkeypatch.delenv("SEEDBUDDY_API_KEY", raising=False)

    exit_code = main(
        [
            "corpus",
            command,
            "--model",
            "seeds",
            "--data-root",
            str(tmp_path / "data"),
        ]
    )

    assert exit_code == 2
    error = capsys.readouterr().err
    assert "SEEDBUDDY_SERVER_URL" in error
    assert "SEEDBUDDY_API_KEY" in error


def test_export_yolo_reads_the_pulled_corpus_manifest(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data_root = tmp_path / "data"
    images = []
    for variant in range(2):
        digest = write_blob(data_root, encoded_image(variant=variant))
        images.append(
            manifest_entry(
                digest,
                split=("train" if variant == 0 else "val"),
                annotation=annotation_document(digest, []),
            )
        )
    write_manifest(data_root, "seeds", images)
    output = tmp_path / "yolo"

    exit_code = main(
        [
            "corpus",
            "export-yolo",
            "--model",
            "seeds",
            "--data-root",
            str(data_root),
            "--output",
            str(output),
        ]
    )

    assert exit_code == 0
    assert "exported 2 images" in capsys.readouterr().out
    exported = sorted(
        path.name for path in (output / "images").rglob(f"*{CANONICAL_EXTENSION}")
    )
    assert exported == sorted(
        f"{image['digest']}{CANONICAL_EXTENSION}" for image in images
    )


@pytest.mark.parametrize("command", ["export-yolo", "local"])
@pytest.mark.parametrize(("model", "tag"), [("other", "Spring"), ("seeds", "Fall")])
def test_local_commands_reject_misfiled_manifest(
    command, model, tag, tmp_path, recipe, capsys
):
    source = write_manifest(tmp_path, model, [], tag=tag)
    target = manifest_path(tmp_path, "seeds", "Spring")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(source.read_bytes())
    output = tmp_path / "output"
    if command == "local":
        spec = tmp_path / "spec.json"
        spec.write_text(
            json.dumps({"model": "seeds", "tag": "spring", "recipe": recipe})
        )
        args = ["training", "local", "--spec", str(spec)]
    else:
        args = ["corpus", "export-yolo", "--model", "seeds", "--tag", "spring"]
    assert main([*args, "--data-root", str(tmp_path), "--output", str(output)]) == 2
    assert "Manifest describes another" in capsys.readouterr().err
    assert not output.exists()


def test_managed_training_sends_preset_and_repeated_tag_ids(monkeypatch):
    from types import SimpleNamespace

    from seedctl.cli import training

    calls = []
    monkeypatch.setattr(
        training,
        "client",
        lambda _: SimpleNamespace(call=lambda name, args: calls.append((name, args))),
    )
    assert (
        main(
            [
                "training",
                "start",
                "--model",
                "seeds",
                "--tag-id",
                "a",
                "--tag-id",
                "b",
                "--worker",
                "gpu",
            ]
        )
        == 0
    )
    assert calls == [
        (
            "start-training-run",
            {
                "model": "seeds",
                "preset": "standard",
                "tagIds": ["a", "b"],
                "targetWorkerId": "gpu",
            },
        )
    ]


def test_local_preset_freezes_cropped_profile_and_reuses_the_saved_recipe(
    tmp_path, monkeypatch, capsys
):
    from seedctl.cli import training

    root = tmp_path / "corpus"
    output = tmp_path / "run"
    entries = []
    for variant, split in enumerate(("train", "val")):
        digest = write_blob(root, encoded_image(1400, 1100, variant))
        annotation = annotation_document(digest, [], width=1400, height=1100)
        entry = manifest_entry(
            digest, width=1400, height=1100, split=split, annotation=annotation
        )
        entry["coverage"] = {
            "kind": "dish",
            "circle": {"x": 600, "y": 500, "radius": 350},
            "margin": 0,
        }
        entries.append(entry)
    path = write_manifest(root, "seeds", entries, tag="Spring")
    manifest = json.loads(path.read_text())
    manifest["model"]["area"] = "dish"
    path.write_text(json.dumps(manifest))
    calls = []

    def interrupt(*args, **kwargs):
        calls.append(kwargs["parameters"])
        raise RuntimeError("simulated interruption")

    monkeypatch.setattr(training, "train_yolo_detector", interrupt)
    args = [
        "training",
        "local",
        "--model",
        "seeds",
        "--preset",
        "standard",
        "--tag",
        "Spring",
        "--data-root",
        str(root),
        "--output",
        str(output),
    ]
    assert main(args) == 2
    assert "simulated interruption" in capsys.readouterr().err
    frozen = json.loads((output / "input.json").read_text())["spec"]["recipe"]
    assert frozen["parameters"]["imgsz"] == 704
    assert "tile" not in frozen["parameters"] and "batch" not in frozen["parameters"]
    record = (output / "record.json").read_bytes()
    assert json.loads(record)["recipe"] == frozen
    monkeypatch.setattr(
        training,
        "compile_training_recipe",
        lambda *a, **kw: pytest.fail("recompiled on resume"),
    )
    assert main([*args, "--resume"]) == 2
    assert calls == [frozen["parameters"]] * 2
    assert (output / "record.json").read_bytes() == record
    args[args.index("standard")] = "fast"
    assert main([*args, "--resume"]) == 2
    assert "Resume inputs differ" in capsys.readouterr().err
