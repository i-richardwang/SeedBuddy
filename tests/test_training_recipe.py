from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from conftest import PARAMETERS

from seedctl.training.recipe import PRESET_IDS, TrainingRecipe, compile_training_recipe


def _recipe() -> dict[str, object]:
    return {
        "baseModel": {"reference": "yolo26n.pt", "digest": "a" * 64},
        "parameters": PARAMETERS,
        "runtime": {"framework": "ultralytics", "version": "8.4.131"},
    }


def test_training_recipe_parser_returns_the_complete_identity() -> None:
    recipe = TrainingRecipe.from_document(_recipe())

    assert recipe.base_model_reference == "yolo26n.pt"
    assert recipe.base_model_digest == "a" * 64
    assert recipe.parameters["epochs"] == 3
    assert recipe.runtime_version == "8.4.131"


def test_training_recipe_requires_the_ultralytics_runtime() -> None:
    recipe = _recipe()
    recipe["runtime"] = {"framework": "other", "version": "1.0"}

    with pytest.raises(ValueError, match="recipe.runtime.framework.*ultralytics"):
        TrainingRecipe.from_document(recipe)


@pytest.mark.parametrize(
    "path",
    sorted((Path(__file__).parents[1] / "configs/yolo26").glob("*.recipe.json")),
)
def test_project_recipe_files_obey_the_training_recipe_contract(path: Path) -> None:
    document = json.loads(path.read_text())
    parsed = TrainingRecipe.from_document(document, str(path))
    assert parsed.base_model_reference == document["baseModel"]["reference"]
    assert parsed.base_model_digest == document["baseModel"]["digest"]
    assert parsed.parameters == document["parameters"]
    assert parsed.runtime_version == document["runtime"]["version"]


def test_training_parameters_accept_the_shared_recipe(recipe) -> None:
    parameters = dict(recipe["parameters"])

    assert (
        TrainingRecipe.from_document({**recipe, "parameters": parameters}).parameters
        == parameters
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("epochs", 0),
        ("patience", 301),
        ("batch", True),
        ("nbs", 0),
        ("nbs", True),
        ("nbs", 1.5),
        ("nbs", 1025),
        ("imgsz", 769),
        ("optimizer", "Other"),
        ("lr0", float("nan")),
        ("warmup_epochs", 11),
        ("mosaic", -0.1),
        ("mixup", 1.1),
        ("copy_paste", "0"),
        ("max_det", 0),
        ("seed", -1),
        ("deterministic", 1),
    ],
)
def test_training_parameters_reject_invalid_values(
    field: str, value: object, recipe
) -> None:
    parameters = dict(recipe["parameters"])
    parameters[field] = value

    with pytest.raises((TypeError, ValueError), match=field):
        TrainingRecipe.from_document({**recipe, "parameters": parameters})


def test_training_parameters_require_the_exact_field_set(recipe) -> None:
    parameters = dict(recipe["parameters"])
    parameters.pop("epochs")

    with pytest.raises(ValueError, match="epochs"):
        TrainingRecipe.from_document({**recipe, "parameters": parameters})

    parameters = dict(recipe["parameters"])
    parameters["augment"] = 1
    with pytest.raises(ValueError, match="augment"):
        TrainingRecipe.from_document({**recipe, "parameters": parameters})


def test_omitted_nominal_batch_retains_runtime_semantics(recipe) -> None:
    parameters = dict(recipe["parameters"])
    parameters.pop("nbs")
    assert (
        "nbs"
        not in TrainingRecipe.from_document(
            {**recipe, "parameters": parameters}
        ).parameters
    )
    assert (
        TrainingRecipe.from_document(
            {**recipe, "parameters": {**parameters, "nbs": 8}}
        ).parameters["nbs"]
        == 8
    )


def test_compile_adapts_resolution_epochs_and_sampling_to_the_corpus():
    def compile(n, edge, **overrides):
        return compile_training_recipe(
            "standard", overrides=overrides, train_images=n, median_frame_long_edge=edge
        ).parameters

    tiled = compile(100, 1057)
    assert (tiled["imgsz"], tiled["epochs"], tiled["tile"]) == (1088, 64, 800)
    whole = compile(1, 400)
    assert (whole["imgsz"], whole["epochs"]) == (640, 80)
    assert {"tile", "batch", "patches_per_image", "foreground_sampling"}.isdisjoint(
        whole
    )
    assert compile(500, 1200)["epochs"] == 30
    explicit = compile(
        100, 400, imgsz=2048, tile=None, epochs=7, nbs=None, erasing=0, batch=2
    )
    assert (
        explicit["erasing"] == 0 and explicit["batch"] == 2 and explicit["epochs"] == 7
    )
    assert {"nbs", "tile", "patches_per_image", "foreground_sampling"}.isdisjoint(
        explicit
    )
    assert (
        compile_training_recipe(
            "fast", train_images=160, median_frame_long_edge=2000
        ).parameters["epochs"]
        == 20
    )


def test_web_and_local_compilers_produce_identical_wire_recipes():
    """Exercise the installed compilers with the same corpus profiles and overrides."""
    web = Path(__file__).parents[1] / "web"
    if not shutil.which("bun") or not (web / "node_modules/zod").is_dir():
        pytest.skip(
            "cross-runtime comparison requires the web development dependencies"
        )
    cases = [
        [preset, overrides, {"trainImages": count, "medianFrameLongEdge": edge}]
        for preset in PRESET_IDS
        for count, edge in (
            (0, None),
            (1, 319),
            (80, 640),
            (100, 800),
            (256, 1056.5),
            (900, 6144),
        )
        for overrides in (
            {},
            {"batch": None},
            {"batch": 3, "nbs": None},
            {"tile": None},
            {"imgsz": 1024, "tile": 1024},
            {"imgsz": 1024, "tile": 2048},
            {"imgsz": 2048, "tile": 640, "epochs": 7, "erasing": 0},
            {"patience": 0, "warmup_epochs": 0, "erasing": None},
        )
    ]
    compiled = subprocess.run(
        [
            "bun",
            "--eval",
            """
        import {resolveTrainingRecipe} from './src/domain/training/recipes.ts';
        const cases = await Bun.stdin.json();
        console.log(JSON.stringify(cases.map(args => resolveTrainingRecipe(...args))));
        """,
        ],
        cwd=web,
        input=json.dumps(cases),
        text=True,
        capture_output=True,
        check=True,
    )
    for (preset, overrides, profile), expected in zip(
        cases, json.loads(compiled.stdout), strict=True
    ):
        assert (
            compile_training_recipe(
                preset,
                overrides=overrides,
                train_images=profile["trainImages"],
                median_frame_long_edge=profile["medianFrameLongEdge"],
            ).to_dict()
            == expected
        )
