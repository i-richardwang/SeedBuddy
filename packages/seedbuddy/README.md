# seedbuddy

Standalone CLI for grouping culture-dish photographs by dish, ranking focus sharpness, and reviewing which shot to upload to [SeedBuddy](https://github.com/i-richardwang/SeedBuddy).

## Usage

```bash
uvx seedbuddy photos sort ~/plates -o ~/plates/plates.json
uvx seedbuddy photos review ~/plates/plates.json
```

`python -m seedbuddy` accepts the same commands.

### `photos sort`

Scans JPEG, PNG, and TIFF files in a directory without modifying them, writes JSON to `-o`, and prints it to stdout:

```json
{
  "dishes": [
    {
      "shots": [
        {
          "path": "/home/lab/plates/plate-02.jpg",
          "sharpness": 0.0,
          "suitable": true,
          "reason": null,
          "alignment": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]
        },
        {
          "path": "/home/lab/plates/plate-01.jpg",
          "sharpness": -0.4,
          "suitable": false,
          "reason": "seeds are out of focus",
          "alignment": [[0.998, 0.052, -41.3], [-0.052, 0.998, 96.8]]
        }
      ]
    }
  ],
  "skipped": [
    { "path": "/home/lab/plates/notes.png", "reason": "no dish found" }
  ]
}
```

- `dishes[].shots`: ordered sharpest first (`shots[0]` is the recommendation).
- `sharpness`: natural log of seed-detail sharpness relative to `shots[0]` (`null` for single-shot dishes).
- `suitable` / `reason`: independent countability check (`seeds are out of focus` or `paper covered by droplets`).
- `alignment`: 2×3 pixel affine matrix mapping this shot onto `shots[0]`.
- `skipped`: unreadable files or images with no detected dish.

**Algorithm notes**:
- **Dish matching**: Matches global dish layout (seeds, substrate, lid) via affine feature agreement and spatial coverage—small local matches (e.g., identical date labels) are rejected; handwriting is not OCR'd.
- **Focus ranking**: Evaluates fine detail relative to seed outline (exposure-invariant) at aligned physical points inside the central 60% of the dish radius, avoiding lid labels.
- **Countability**: Evaluated per image independently of ranking, checking crisp seed contrast on filter paper inside the rim.

### `photos review`

Starts a local web UI to inspect aligned shots per dish and confirm or override the suggested image. Saves a `decision` object on each dish in the same JSON file:

```json
{
  "shots": ["..."],
  "decision": {
    "chosen": "/home/lab/plates/plate-01.jpg",
    "suitable": true,
    "note": "thin, but each seed is separate"
  }
}
```

`decision.suitable` is `true`, `false`, or `null` (unsure). Re-running `photos sort` into a file that already contains decisions is refused.

### Into the workbench

Record an observation or add photos to one, then drop `plates.json` together with the folder’s photos, or select them all in the file chooser. The workbench reads the file in the browser and matches photos by filename:

- Each dish contributes one photo: `decision.chosen`, or `shots[0]` where nobody reviewed the dish. Other shots of the dish and `skipped` files are left out.
- A photo is marked unclear when `decision.suitable` is `false` or, without a decision, when the chosen shot’s `suitable` is `false`. Its row shows the reviewer’s `note` or the `reason`. A decision of `null` marks nothing.
- Photos keep the order of `dishes`, so *Match in order* pairs them with units in shooting order. A dish whose photo is missing keeps its place and its unit stays blank. A unit that was not photographed can also be left blank, which moves the later photos down.

Files not named in `plates.json` are added as usual. Nothing is added if the file cannot be read as a record of sorted photographs, or if photos cannot be told apart by filename: when the file names two photos alike in different folders (`left/A.jpg` and `right/a.jpg`), or when several uploaded files share the name of one photo in it. Names are compared without regard to case.

## Publishing

Version is in `packages/seedbuddy/pyproject.toml`. From the repository root (with an empty `dist/` and `UV_PUBLISH_TOKEN` set):

```bash
uv build --package seedbuddy
uv publish
```
