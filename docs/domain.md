# Records, models and sample corpora

See [Readings](readings.md) for count precedence, baselines, exclusions, and summaries.

## Terms

- **Reading**: Count for a `(unit, observation)` cell from manual entry, confirmed annotation, or effective-version detection.
- **Worker**: Enrolled compute machine—**shared** (admin-enrolled, available to all) or **personal** (account-enrolled, cascade-deleted with the account).
- **API key scopes**: `Models & training`, `Experiment records`, `Image annotation`.

## Experimental design

- **Experiment**: Case-insensitively unique name, protocol metadata, start date (`inoculatedOn`), a `countsUnclear` flag, one recognition model and one [measurement](readings.md#measurement) shared by all observations.
- **Treatment & unit**: At least one treatment and one unit per treatment; unit codes are unique per experiment. Renaming or moving a unit preserves its ID and history. A unit may name its own baseline observation or initial count.
- **Observation & photo**: An observation holds a date, a note and the evidence recorded that day. It does not say what to count. At most one observation per experiment per day (never before the start date) and at most one canonical photo per `(unit, observation)`. Source filename is traceability metadata only; replacing/unmatching keeps the canonical image and annotations.
- **Manual count**: Each `(unit, observation)` has at most one standing manual tally, the head of an immutable [revision history](readings.md#manual-count-history).
- **Result version**: A permanent, numbered copy of the experiment’s results and the evidence they rest on. Publishing one changes nothing about the experiment, which can still be edited, archived or reopened. [Result versions](readings.md#result-versions)
- **Archive**: An archived experiment is read-only and leaves the active list. Archiving one that has records publishes a result version, which the experiment reads until it is reopened.
- **Lifetime invariants**:
  - Photos, manual counts, and culture events block deletion of their unit, observation, treatment, or experiment. Deleting an eligible treatment deletes its units.
  - An experiment that is a [source of samples](#sample-sync) cannot be deleted or change its model until someone with a say over the model removes it from the sources.
  - Result versions are never edited or deleted. An experiment with one, made by archiving included, cannot be deleted or change its model, even after its records are cleared. Its units and observations can still be deleted when they hold no records; the version keeps its own copy.
  - Start date and observation date edits must preserve event lifetimes.
  - Terminal culture events (`discarded`, `harvested`, `missing`) occur at most once per unit with no subsequent records.
  - Custom rate baselines do not block observation deletion; deleting the named observation resets affected units to the first observation.
  - The first observation fixes the experiment’s model. An empty experiment can change models, clearing any previous version pin, unless it is a [source of its model’s samples](#sample-sync). The measurement can change at any time while the experiment is active, and every count and rate follows it.

## Photo inbox

Each account has a private inbox keyed by image digest. Placing a photo in an observation or model corpus releases that account’s copy. Deleting an account clears its inbox.

## Models and versions

- Model IDs are unique; classes (≤6) are fixed at creation (only built-in releases append classes via migration). Versions, experiments, reviews, samples, and runs block model deletion.
- A model suggests what new experiments count (`numeratorClasses`) and divide by (`denominatorClasses`). Built-in `seed-detector` defaults to `area: "dish"` and suggests `["germinated"]` over `["ungerminated", "germinated", "dead"]`; new models default to `area: "image"` and all classes for both.
- **Freezing rule**: Settings changes apply only to future artifacts—existing experiments, AI runs, training snapshots, and trained versions (`inference.area`) keep their frozen settings. Dish-area inference waits for a framing override or a completed analysis from the current recipe. A completed analysis with no dish candidate uses the full image.
- **Version selection**: Training publishes candidates without auto-selecting them; comparison scores held-out validation images read by both versions. Switching versions queues detections and reuses existing ones when switching back; experiments with a pin retain their selected version. Before the switch, the workbench [previews its effect](readings.md#previewing-a-version) on the experiments that follow the default. Archiving an experiment with records captures the current default if available and preserves existing pins. An experiment archived without a version stays versionless when a default is later activated. An archived experiment reads its result version, so later changes to a shared image do not reach it. Archived experiments allow inspection, export, publishing a result version and reopening. Experiment writes lock the experiment row and reject archived records. Reopening keeps the result version, and retains the pin by default or clears it when the caller requests the model default.

## Model samples and validation

A version with weights and no retirement timestamp can become current or be pinned to an experiment. Retiring a non-current version preserves weights, training provenance, detections and existing pins. A retired dish-area version cannot read a new framing, so an active experiment pinned to it loses the detection of a photo whose framing changes. A version with retained weights can be restored. A newly created model supports manual annotation before its first import or training run.

A model’s corpus contains one sample per canonical image digest. The sample stores its filename, addition time and train or validation split. Uploads and photographs from linked experiments share this corpus. Unconfirmed samples queue detection when the model has a current version. Tags group samples within a model. Tag names are case-insensitively unique within their model. A tag may have the same name as its model ID. Renaming or deleting a tag preserves its samples.

Training freezes the confirmed annotations in the whole corpus or the union of selected tags. New samples receive a stable split when added to the corpus, [a whole culture dish at a time](#culture-dishes-and-splits). A snapshot requires at least one confirmed training image and one confirmed validation image in the selected scope. Once a model has trained on an image in a snapshot or a declared offline corpus, that image’s dish stays in the training split even after removal and reimport. Each run retains its scope label even when another tag selection produces the same snapshot.

The live benchmark starts with confirmed validation samples. It excludes every image identified as training input for either compared version, and every other photo of the same dishes, using managed snapshots, imported training digest lists and imported snapshot IDs that resolve to a local snapshot of the same model. An explicit empty training list establishes known membership. An import with neither a list nor a matching snapshot has unknown overlap. Accuracy uses the remaining images read by both versions.

### Culture dishes and splits

Photos of one dish show the same seeds on different days. A version scored on one after training on another would be scored on what it has seen, so a dish is on one side of a model’s split as a whole.

- **Which photos show one dish**: Every unit has a `dish_id`, at first its own. A photo shows the dish of the first unit it is given to, and keeps showing it after it leaves that unit. Giving it to another unit, whether or not the first still holds it, makes both one dish, and so on through any chain of shared photos. It makes no difference whether the shared photo is a sample. Dishes are only ever joined: no removal, move or deletion parts them. That includes a photo given to the wrong unit and then moved, whose two units stay one dish. Neither does deleting the photo from storage: uploaded again, it shows the dish it showed before. Only a photo that never had a unit is a dish of its own.
- **New samples** follow their dish. If any of its photos is in train or was trained on, they train. If its samples validate, they validate. Otherwise an imported manifest’s split decides, or else a hash of the dish. A corpus that would lack one side gets a dish on it.
- **Changing a split** moves every sample of the dish, and the workbench says how many. A dish with a photo the model has trained on cannot move to validation.
- **Joining dishes later** can bring a dish onto both sides. It then moves to train as a whole, at the latest before a run freezes its samples, and no dishes can be joined between that move and the freeze. No snapshot holds a dish on both sides or validates on a dish the model has already trained on.

### Sample sync

An experiment can be a source of its model’s samples: its photos then join the corpus by themselves. None is until someone adds it, under **Manage sample sources** on the model’s Samples tab or with [`set-model-sample-source`](agent-api.md#model-corpus-operations). What enters a model’s corpus is a decision about the model, so it takes the `models` scope, and no experiment setting carries it. A photo qualifies when its annotation for the model is confirmed, the photo is not marked unclear and no culture event excludes its unit on that day. It enters like any other sample and follows its dish.

- **When**: Adding a source adds every photo that qualifies at once. After that, photos join in the background, seconds after whatever made them eligible: a confirmed annotation, a cleared unclear mark, a removed culture event. Starting a training run syncs first, whatever scope it trains on, so no confirmed photo is missing from the samples it freezes.
- **Only adds**: Marking a photo unclear later, excluding its unit or removing the source leaves samples in place. Remove them in the corpus.
- **Removal is remembered**: Removing a sample from the corpus keeps the sync from adding it back, also when the photo has since been deleted from storage and is uploaded again. Adding the image by hand, from an experiment or a manifest, lifts that.
- **Archived experiments** keep syncing, since an archive freezes readings and not the model’s corpus.
- **Changing an experiment’s model or deleting the experiment** is refused while it is a source. Someone with the `models` scope removes it from the model’s sources first, and can later add it to those of its new model.
- **Tags**: Synced samples have none, so a run scoped to tags does not include them until they are tagged.

## Corpus transfer

The corpus manifest is the interchange format for a whole model corpus or one tag. The manifest identifies its model in `model.id`. Its required `tag` field holds either `null` for the full corpus or a tag name on that model. Import requires compatible classes in the same order, all referenced blobs and compatible canonical annotations. Repeated imports preserve filenames, splits and existing reviews. Import adds unclear marks and ignores detections. A tagged manifest attaches all its images to the specified tag. A full-corpus import preserves tag memberships.

A transfer supports up to 10,000 images, 16 MiB of manifest JSON and 64 MiB per canonical image. A ZIP starts with `corpora/<model>/corpus.json` for a full corpus or `corpora/<model>/tags/<stem>.json` for a subset. Canonical image blobs follow under `blobs/<xx>/<sha256>`. The local data root uses the same paths.

Both tools lowercase tag names for manifest filenames. They percent-encode the UTF-8 stem, leaving ASCII letters, digits and `-_.!~*'()` unchanged. For a Windows device name such as `CON` or `NUL.txt`, they also percent-encode the first letter. If the encoded name plus `.json` exceeds 200 ASCII bytes, keep the first 160 encoded characters, discard any incomplete trailing percent escape, then append a hyphen and the first 16 lowercase hex digits of the SHA-256 of the UTF-8 stem. Download names apply the same encoding to `<model>` or `<model>-<tag>` using the original spelling, followed by `.zip`. The manifest carries the original tag name.
