# Readings

Rules for what an experiment measures, per-unit counts, exclusions, rates, treatment summaries, and Excel and CSV exports. `web/src/domain/experiments/analysis.ts:unitAnalysis` is the single source of truth shared by the UI, summaries, Agent API, and both exports.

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

Experiments from before this setting took it from their observations: the first day’s classes became the denominator and the last day’s the numerator, under `measured_day`.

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

In an active experiment, a detection must match the version’s [current framing](images.md#dish-analysis). A full-image version always uses the full frame. An archived experiment reads its frozen evidence even if the dish framing changes.

Archiving freezes the records, version binding and each photo’s confirmed revision, detection and unclear mark. The workbench asks for confirmation when detections are pending or failed, or when any other photo gives no reading and lacks a complete manual tally. A photo is checked for the numerator classes, and for the denominator classes on a day that supplies a denominator, so a detection whose version does not find one of them counts as unread. Archived observations create no inference demand. A missing detection stays missing and an experiment archived without a version stays versionless. Reopen to edit records, follow live evidence and request missing detections.

Drafts and pending AI suggestions are available for review in active experiments. A confirmed annotation can supply experiment counts and, for a model sample, enter future training snapshots.

## Baselines and rates

- **Rate**: `reading.count / denominator.count` requires an included reading and a positive denominator. Rates above 100% retain their measured value and carry a warning in the workbench and export. A visible proportion cannot exceed 100%.
- **Denominator**: Each cell carries the `denominator` its rate uses, with its observation, count, source and gap. The source is `manual`, `review`, `detection` or, under `fixed_count`, `fixed`. Under `measured_day` the baseline observation and the days before it have none.
- **Baseline**: The denominator all of a unit’s days share. Under `measured_day` it is counted on the first observation unless the user names a later one (never inferred automatically). Deleting that observation reverts the unit to the first. Under `fixed_count` it is the initial count. Under `same_day` a unit has no baseline.
- **Nullability**: A counted denominator is missing (`gap`: `unread` | `unclear` | `event`) if its observation has no valid count over `denominatorClasses` or is excluded. A valid count of zero retains its source and count and has gap `zero`.

## Doubts worth checking

Two warnings point reviewers at counts that deserve a look. Neither changes a count, a rate or an exclusion.

- **Count drop** (`countDrop`): an included reading is lower than the unit’s previous included reading. Empty and excluded observations are skipped. A numerator that includes `ungerminated` without `germinated` is exempt, since seeds leave that class as they germinate.
- **Detection confidence** (`image.uncertainty`): the number of boxes, how many scored below 0.5 and the lowest score, whatever their class. It is given only while an unreviewed detection has boxes. The scores are read from stored detections, so only reads that name their units (a unit page, one unit) include them; reads of a whole experiment return null. The inspector and the count’s tooltip report any low score. The table icon and the day marker appear once low scores reach a tenth of the boxes.

A day marker turns to the warning tone while its photo is unreviewed and carries either doubt.

## Attribution

Manual tallies and culture events record the account that entered them in `recorded_by`, from the workbench and the Agent API alike. Rows from before this was recorded, or whose account was deleted, have none. The unit inspector names that account for the manual count and culture events of the observation shown.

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
- **Excel export (`.xlsx`)**: **Records** and **Rates** have a numeric value and a status column for each observation. The second sheet is named **Visible proportion** under `same_day`. The status identifies the reading source, class coverage, unclear photos and exclusions; on the second sheet it also explains why an included reading lacks a rate, citing the baseline date when another day is at fault. Missing or excluded values are blank. Both sheets give the unit’s latest culture status and its shared denominator: the baseline count and any custom baseline date under `measured_day`, the initial count under `fixed_count`, nothing under `same_day`. **Summary** reports count and rate separately for every treatment and day, with n, mean, sample SD, SE and the reasons units lack rates. The workbook includes the measurement as a formula, the effective version, archive status, unclear-photo policy and experiment, treatment and observation notes.
- **Long CSV (`/experiments/$experiment/records.csv`)**: One row per unit and observation over the same cells as the workbook, for R, Prism or SPSS. Column names are fixed English identifiers in every language. `baseline_mode`, `rate_kind`, `numerator_classes` and `denominator_classes` repeat the measurement on every row. `rate` is always that row’s `numerator_count` divided by its `denominator_count`; `denominator_source` and `baseline_date` say where the denominator came from. Each model class has a raw `class_<name>` count from the manual tally when that supplies the reading, otherwise from the confirmed annotation or the detection. An empty field means nobody counted that class; zero means none were found. Excluded rows keep their counts, so filter on `excluded` before analysis. The class columns join names with `;`. The file is UTF-8 with a byte order mark: `readr::read_csv` handles it, and base R needs `fileEncoding = "UTF-8-BOM"`.
