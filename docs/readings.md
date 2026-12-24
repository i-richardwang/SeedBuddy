# Readings

Rules for what an experiment measures, per-unit counts, exclusions, rates, treatment summaries, and Excel and CSV exports. `web/src/domain/experiments/analysis.ts:unitAnalysis` is the single source of truth shared by the UI, summaries, Agent API, and both exports. What an experiment comes to is one `ExperimentResult`: its design, each unit on each day, and the statistics. `readResult` in `web/src/server/queries/read-result.ts` returns it for the live records, a [result version](#result-versions) or a model version nobody uses yet. Summaries, evidence, exports and comparisons all start there. A page of units reads only its own units, through the same functions.

## Measurement

An experiment states once, in `experiment.measurement`, what every observation counts and what that count divides by. `web/src/domain/experiments/measurement.ts` defines it, and nothing else decides which classes a day counts.

- **Numerator** (`numeratorClasses`): the count of every observation, so all days measure the same quantity.
- **Denominator** (`baselineMode`): one of three modes, each with only its own fields. The database enforces the same shapes.

| `baselineMode` | Each count divides by | Days with a rate | `rateKind` |
| --- | --- | --- | --- |
| `measured_day` | The unit’s count over `denominatorClasses` on its baseline observation | After the baseline observation | `rate` |
| `fixed_count` | The unit’s `initialCount`, otherwise `defaultInitialCount` | Every day | `rate` |
| `same_day` | The unit’s count over `denominatorClasses` on that same day | Every day | `visible_proportion` |

A **visible proportion** is not a germination rate. Grown seedlings can hide seeds that never germinated, so what is visible on a day is not what the unit started with. The workbench, charts, both exports and the Agent API therefore name it separately and never label it a rate. Its numerator classes must be among its denominator classes, and both counts come from one source.

A new experiment starts with its model’s suggested classes under `measured_day`: for `seed-detector`, `germinated` over `ungerminated + germinated + dead` on the first observation. Changing the measurement recounts stored tallies without re-running inference. Settings of a mode the experiment has left stay stored but have no effect, and a baseline or initial count can only be set under the mode that uses it.

Experiments from before this setting took it from their observations: the first day’s classes became the denominator and the last day’s the numerator, under `measured_day`. A single day gave both. Only where it still had the classes `seed-detector` came with then, `ungerminated + germinated + dead`, did it count `germinated` over them; any other choice of classes was kept as it was. Where the change alters what a day counts, the experiment has a result version named “Pre-upgrade” that keeps its results as they were.

## Classes

- Built-in `seed-detector` classifies each visible seed into one of four states: `germinated` (radicle/shoot broke coat; stays germinated), `empty` (no embryo), `dead` (dead embryo), `ungerminated` (intact). Seeds occluded by grown seedlings are left unboxed.
- A detection supplies a count only when its version supports every class that count needs. A supported class with no boxes contributes zero. If coverage is incomplete, the sheet reports a null reading and lists the missing classes in `unfoundClasses`.

## Precedence

Each `(unit, observation)` cell holds at most one photo and one manual tally:
1. **Manual tally** (highest precedence when it answers every class of the count). An omitted class is unanswered, not zero. When the measurement comes to need a class the tally lacks, the count falls back to an eligible photo reading or becomes empty.
2. **Confirmed canonical annotation** (`review`), including a confirmed image with zero boxes.
3. **Detection from the pinned experiment version or, for a following experiment, the model default** (`detection`).

A manual entry must answer every class the measurement reads off that day, as given by `requiredManualClasses`:

| `baselineMode` | Observation that is a baseline for any unit | Other observations |
| --- | --- | --- |
| `measured_day` | Numerator and denominator classes | Numerator classes |
| `fixed_count` | — | Numerator classes |
| `same_day` | — | Denominator classes, which include the numerator |

The entry dialog, the write and the review queue share that function. An entry may answer more classes than it must.

In an active experiment, a detection must match the version’s [current framing](images.md#dish-analysis). A full-image version always uses the full frame. An archived experiment reads its result version, so a later framing does not reach it.

Archiving an experiment that has records publishes a [result version](#result-versions), and the experiment reads that version until it is reopened. The workbench asks for confirmation when detections are pending or failed, or when any other photo gives no reading and lacks a complete manual tally. A photo is checked for the numerator classes, and for the denominator classes on a day that supplies a denominator, so a detection whose version does not find one of them counts as unread. Archived observations create no inference demand. A missing detection stays missing and an experiment archived without a version stays versionless. Reopen to edit records, follow live evidence and request missing detections; the result version stays. An experiment without photos, counts or culture events has no result, so archiving only puts it away and it can still be deleted once reopened.

Drafts and pending AI suggestions are available for review in active experiments. A confirmed annotation can supply experiment counts and, for a model sample, enter future training snapshots. When the experiment is a [source of its model’s samples](domain.md#sample-sync), confirming also makes the photo a sample.

## Previewing a version

Making another version the default changes the detections that following experiments read. `web/src/domain/experiments/version-preview.ts` shows the effect beforehand and stores nothing. For each active experiment without a pin, `readResult` works out the result twice, once as it stands and once with the candidate’s fresh detections in place of the current ones, and the preview summarizes the [comparison](#comparing-results) of the two. The workbench shows it before the switch and `preview-model-version-impact` returns it to agents.

- **Coverage**: how many of the unconfirmed photos the candidate has read. Confirmed photos and complete manual counts read the same under any version.
- **Missing classes**: classes the measurement needs and the candidate cannot find. These are known from the version alone, before it has read a photo. The photos it reads then lose their count or their rate.
- **Counts and rates**, each on its own: how many cells change their value, lose it or gain one, the furthest any treatment mean moves, and how many means are lost or gained. With no mean on both sides there is no movement to report, which the preview says instead of showing none.

Photos the candidate has not read keep their present reading in the preview, so it covers only what is known. A candidate normally reads validation samples and no other photos until it becomes the default or an experiment pins it. An experiment none of whose photos it has read shows its coverage and missing classes alone.

## Baselines and rates

- **Rate**: `reading.count / denominator.count` requires an included reading and a positive denominator. Rates above 100% retain their measured value and carry a warning in the workbench and export. A visible proportion cannot exceed 100%.
- **Denominator**: Each cell carries the `denominator` its rate uses, with its observation, count, source and gap. The source is `manual`, `review`, `detection` or, under `fixed_count`, `fixed`. Under `measured_day` the baseline observation and the days before it have none.
- **Baseline**: The denominator all of a unit’s days share. Under `measured_day` it is counted on the first observation unless the user names a later one (never inferred automatically). Deleting that observation reverts the unit to the first. Under `fixed_count` it is the initial count. Under `same_day` a unit has no baseline.
- **Nullability**: A counted denominator is missing (`gap`: `unread` | `unclear` | `event`) if its observation has no valid count over `denominatorClasses` or is excluded. A valid count of zero retains its source and count and has gap `zero`.

## Doubts worth checking

Two warnings point reviewers at counts that deserve a look. Neither changes a count, a rate or an exclusion.

- **Count drop** (`countDrop`): an included reading is lower than the unit’s previous included reading. Empty and excluded observations are skipped. A numerator that includes `ungerminated` without `germinated` is exempt, since seeds leave that class as they germinate.
- **Detection confidence** (`image.uncertainty`): the number of boxes, how many scored below 0.5 and the lowest score, whatever their class. It is given only while an unreviewed detection has boxes. The scores are read from stored detections, so only reads that name their units (a unit page, one unit) include them; reads of a whole experiment return null, except from a result version, which keeps them. The inspector and the count’s tooltip report any low score. The table icon and the day marker appear once low scores reach a tenth of the boxes.

A day marker turns to the warning tone while its photo is unreviewed and carries either doubt.

## Attribution

Manual tallies and culture events record who entered them in `recorded_by`, from the workbench and the Agent API alike. A culture event refers to the account and loses its author with it. A manual tally and a result version keep the author’s name as it was, and deleting the account leaves them untouched. Rows from before this was recorded have none. The unit inspector names the author of the manual count and culture events of the observation shown.

## Manual count history

Each manual tally of a cell is an immutable revision with its own ID, time and author. Changing a tally adds a revision and clearing it adds one without a tally, so the inspector can list every count the cell has had. The cell reads the latest revision; after a clearing it falls back to its photo.

- **Unchanged entries**: Entering the tally that already stands, or clearing an empty cell, adds nothing.
- **Only what was changed**: The entry dialog saves the units whose numbers were edited or whose count was cleared, and nothing else. The classes shown follow the current measurement, so a count entered for other classes can look empty or incomplete there. It is neither cleared nor in the way of the other units. Clearing is an action of its own and can be undone until saving. Emptying every number of a unit clears its count only when the dialog shows every class that count holds.
- **Concurrent edits**: Every entry names the revision it replaces in `expectedRevisionId`, or null when it saw no count. If another count stands by then, the whole request is refused with `manual_reading_conflict` and the affected units are named.
- **What an entry started from**: The entry dialog ties an entry to the count on screen when the first number was typed or the count cleared. Loading the units again, by searching, paging or refreshing, never ties it to a newer one. If the count of a unit has changed since, the dialog names the unit, and its entry can no longer be saved until **Load latest counts** starts that unit over from the new count. What was entered for the other units is kept.
- **Deletion**: A standing tally blocks deleting its unit or observation. Once every tally is cleared the unit or observation can be deleted. Its history stays in the database for audit, though no page lists it any more, and goes only when the whole experiment is deleted. An experiment with a result version never can be. Result versions keep the counts they froze.
- **Older counts**: Tallies from before the history existed are the first revision of their cell. What they had overwritten is not recoverable.

## Exclusions

Excluded cells are omitted from summaries and day comparisons without deleting data or blocking training (changing flags/events never re-runs inference):
1. **Culture events** (take precedence over `unclear`):
   - `contaminated`, `discarded`, `missing`: exclude from the recorded observation onward.
   - `harvested`: keeps the recorded observation included; excludes subsequent observations.
   - `nonviable`: does not exclude.
2. **Unclear photos**: Unless the experiment enables `countsUnclear`, an unclear image excludes **only** the cell whose reading comes from that photo (a valid manual count overrides it; other days of the unit stay included).
3. Event exclusions also apply to empty days. The earliest applicable event determines the reason. Ties prefer a terminal event, then the latest recording time, then the greatest event ID.

## Summaries and export

- **Treatment summary (`domain/experiments/summary.ts`)**: Always aggregates across **all units** (never paginated subsets), treating each **unit** as one replicate (`n = included units`, never seed count). Treatment rate is the mean of per-unit rates (not pooled totals). `sd` and `se` are `null` when `n < 2`. Reports `unrated` units that have a valid count but no usable denominator. `rateKind` says whether its rates are rates or visible proportions. Hypothesis testing is left to downstream tools.
- **Evidence (`domain/experiments/evidence.ts`)**: Every number in the summary table opens the units behind it. Each unit of the treatment is listed with its numerator and denominator, its rate, the source and author of its reading, and either that it counts or why it does not. `cellAbsence` in `domain/experiments/composition.ts` gives the reason. The numbers of a result version open the same way, from what the version kept. There each unit unfolds to the evidence itself: the photo, the confirmed annotation’s counts with their revision ID or the unconfirmed detection’s with its version, the dish, the manual count with its author, time and revision ID, and the exclusion. The evidence brings its own design and a fingerprint of the whole result it belongs to, so a count changed and changed back is noticed too. When the records have changed since the page was loaded, the drawer says so and offers to refresh the page.
- **Composition (`domain/experiments/composition.ts`)**: A mean can move because its units changed rather than because the seeds did. Each treatment and day is compared with the last earlier observation on which the treatment has a value for the same measure, so an empty day in between is skipped. Two days that counted different classes, as in results [from before the upgrade](#result-versions), are not compared, and neither the summary nor the unit table shows a change between them. The summary takes the changes of every day in one pass over the observations. The result lists the units that stayed, left and joined, with the reason each was absent, and gives the mean of the **matched** units, which count on both days, beside the mean of all units. The gap between the two changes is what the units leaving or joining contributed. The summary table marks n when any unit left or joined, even if n is the same.
- **Excel export (`.xlsx`)**: **Records** and **Rates** have a numeric value and a status column for each observation. The second sheet is named **Visible proportion** under `same_day`. The status identifies the reading source, class coverage, unclear photos and exclusions; on the second sheet it also explains why an included reading lacks a rate, citing the baseline date when another day is at fault. Missing or excluded values are blank. Both sheets give the unit’s latest culture status and its shared denominator: the baseline count and any custom baseline date under `measured_day`, the initial count under `fixed_count`, nothing under `same_day`. **Summary** reports count and rate separately for every treatment and day, with n, mean, sample SD, SE and the reasons units lack rates. The workbook includes the measurement as a formula. Where the days of a pre-upgrade result counted different classes, no single formula holds: the workbook says that each observation goes by its own classes, and names them under each date and in every row of **Summary**. It also gives the effective version, archive status, unclear-photo policy and experiment, treatment and observation notes. Exported from a result version, which includes every archived experiment with records, it also names that version and when it was published, and the filename ends in `v<version>`.
- **Long CSV (`/experiments/$experiment/records.csv`)**: One row per unit and observation over the same cells as the workbook, for R, Prism or SPSS. Its columns are the `RESULT_COLUMNS` of `domain/experiments/result.ts`, fixed English identifiers in every language. Read them by name, since later versions may add columns.
  - **Conditions**: `experiment_id` to `treatment_note` repeat the experiment’s design, model version, measurement and treatment on every row. `experiment_id`, `treatment_id`, `unit_id` and `observation_id` stay the same when a name, code or date changes.
  - **Reading**: `rate` is always that row’s `numerator_count` divided by its `denominator_count`, and `rate_kind` says what it means. `numerator_classes` names what that day counts. `denominator_source`, `baseline_observation_id` and `baseline_date` say where the denominator came from. Excluded rows keep their counts, so filter on `excluded` before analysis. `culture_events` lists the events recorded that day.
  - **Evidence**: `image_digest`, `annotation_revision_id`, `manual_revision_id`, `detection_version_id`, `framing_digest` and the dish’s `dish_x`, `dish_y` and `dish_radius` identify what the row was read from. The detection columns are empty once an annotation is confirmed.
  - **Classes**: Each model class has a raw `class_<name>` count from the manual tally when that supplies the reading, otherwise from the confirmed annotation or the detection. An empty field means nobody counted that class; zero means none were found.
  - **Origin**: `archived`, `release_version`, `release_label` and `released_at` come last and name the result version the file was exported from. The last three are empty in an export of live records.
  - **Format**: Lists of names are joined with `;`. Text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return and is not a plain number gets a leading apostrophe, so that a spreadsheet program does not run it as a formula. Numbers, negative ones included, are never changed. The file is UTF-8 with a byte order mark: `readr::read_csv` handles it, and base R needs `fileEncoding = "UTF-8-BOM"`.

## Result versions

A result version (`release` in the code and the Agent API) keeps what an experiment came to at one moment: its design, the model’s name and classes, the model version, every cell with its reading, denominator, rate and exclusion, and the statistics. The numbers themselves are stored, so a later change to how they are worked out cannot change a published one. For every photo it also keeps the confirmed revision, the detection with its boxes and framing, the dish, and the unclear mark. Versions are numbered from 1 within their experiment and are never changed or deleted.

| `kind` | Made by | Label |
| --- | --- | --- |
| `published` | Publishing from the workbench or with `create-experiment-release` | Up to 120 characters, with an optional note |
| `archived` | Archiving an experiment that has records | “Archived”, in the reader’s language |
| `upgraded` | The first start after the upgrade to one [measurement](#measurement) per experiment | “Pre-upgrade”, in the reader’s language |

- **Publishing**: Active and archived experiments can both be published. An archived one publishes the result and evidence it was archived with. An experiment without photos, counts or culture events has no result to publish. When photos lack a finished reading, the dialog says so with the same check as archiving, and publishing remains possible. Those photos stay unread in that version.
- **Archiving**: An archived experiment reads the version its archiving made, on every page and in every export. Reopening returns to the live records and leaves the version in the list.
- **Reading back**: A version opens with its own summary, and each number opens its evidence. `/experiments/$experiment/releases/$release/workbook` and `/experiments/$experiment/releases/$release/records.csv` export it at any time.
- **What can be recomputed**: Readings from a confirmed annotation or a manual count rest on a revision that is kept for good. An unconfirmed detection was never checked by a person. Its boxes are kept, but the count is only as good as the model version that made it, and the evidence drawer says how many units rest on one.
- **From before the upgrade**: Every observation used to name its own classes. The first start keeps those results, counted by the old rules, for each archived experiment with records and for each active one with a day that counts something else now. Neither framing nor the dish was recorded then, so those versions have none and never show the ones the photo has today. Where days counted different classes, the version is labelled “Each observation by its own classes”, every day names what it counted, and there is no change between such days and no trend line.

## Comparing results

`diffResults` in `web/src/domain/experiments/result.ts` compares any two results of an experiment: two versions, a version and the live records, or two model versions in the [preview](#previewing-a-version). It walks the same columns as the long CSV, so `isSameResult` is true exactly when both sides export the same table, its origin columns aside, and have the same statistics. `release-snapshot.test.ts` changes every stored value in turn to check this. The differences come in five parts:

- **Conditions**: changed settings of the experiment, a treatment, a unit or an observation, by exported column. A change made alike to several of them is given once. The model’s classes are a condition of the experiment too, as `model_classes`: each has a column of its own, so one added, removed or moved makes another table, even where nothing was counted under it.
- **Subjects**: treatments, units and observations that only one side has.
- **Statistics**: treatment means, sample SD and n that differ on a day.
- **Cells**: a unit on a day whose count, classes, denominator, rate, source, exclusion, unclear mark or events changed. A rate can differ alone, when a version was worked out by an older rule. The workbench names it only then, since any other change of rate follows from one already listed.
- **Evidence**: cells whose numbers stand but were read from another photo, annotation, count, detection or dish. No statistic follows from these, so the workbench lists them last.

Rows are matched by ID, so a renamed treatment or unit is a changed condition and not a loss and a gain.
