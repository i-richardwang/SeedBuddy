# Readings

Rules for per-unit counts, exclusions, germination rates, treatment summaries, and Excel and CSV exports. `web/src/domain/experiments/analysis.ts:unitAnalysis` is the single source of truth shared by the UI, summaries, Agent API, and both exports.

## Classes and observations

- Built-in `seed-detector` classifies each visible seed into one of four states: `germinated` (radicle/shoot broke coat; stays germinated), `empty` (no embryo), `dead` (dead embryo), `ungerminated` (intact). Seeds occluded by grown seedlings are left unboxed.
- A detection supplies a reading only when its version supports every class requested for that count. A supported class with no boxes contributes zero. If coverage is incomplete, the sheet reports a null reading and lists the missing counted classes in `unfoundClasses`.
- Experiments select the recognition model. Each observation selects `countedClasses` (≥1 class) from that model. Changing `countedClasses` recounts existing stored tallies without re-running inference. Typical germination design: Day 0 counts `["ungerminated", "germinated", "dead"]` (excluding `empty`); later days count `["germinated"]`.

## Precedence

Each `(unit, observation)` cell holds at most one photo and one manual tally:
1. **Manual tally** (highest precedence when complete): must supply every class in `countedClasses`. An omitted manual class is unanswered. When the question expands beyond the manual tally, the cell falls back to an eligible photo reading or becomes empty.
2. **Confirmed canonical annotation** (`review`), including a confirmed image with zero boxes.
3. **Detection from the pinned experiment version or, for a following experiment, the model default** (`detection`).

In an active experiment, a detection must match the version’s [current framing](images.md#dish-analysis). A full-image version always uses the full frame. An archived experiment reads its frozen evidence even if the dish framing changes.

Archiving freezes the records, version binding and each photo’s confirmed revision, detection and unclear mark. The workbench asks for confirmation when detections are pending or failed, or when any other photo gives no reading and lacks a complete manual tally. That includes a detection whose version does not find a counted class. Archived observations create no inference demand. A missing detection stays missing and an experiment archived without a version stays versionless. Reopen to edit records, follow live evidence and request missing detections.

Drafts and pending AI suggestions are available for review in active experiments. A confirmed annotation can supply experiment counts and, for a model sample, enter future training snapshots.

## Baselines and rates

- **Baseline**: Denominator for a unit's rates—defaults to the unit's count on the experiment's first observation.
- **Custom baseline**: A user may assign a later observation as a unit's baseline (evaluated over the **first observation's** `countedClasses`; never inferred automatically). Deleting that observation reverts the unit to the first observation.
- **Nullability**: A baseline is missing (`gap`: `unread` | `unclear` | `event`) if that observation has no valid count over those classes or is excluded. A valid count of zero retains its source and count and has gap `zero`.
- **Rate**: `cellCount / baselineCount` requires an included reading strictly after the effective baseline and a positive denominator. Rates above 100% retain their measured value and carry a warning in the workbench and export.

## Doubts worth checking

Two warnings point reviewers at counts that deserve a look. Neither changes a count, a rate or an exclusion.

- **Count drop** (`countDrop`): an included reading is lower than the unit’s previous included reading over the same `countedClasses`. Empty and excluded observations are skipped. Counts that include `ungerminated` without `germinated` are exempt, since seeds leave that class as they germinate.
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

- **Treatment summary (`domain/experiments/summary.ts`)**: Always aggregates across **all units** (never paginated subsets), treating each **unit** as one replicate (`n = included units`, never seed count). Treatment rate is the mean of per-unit rates (not pooled totals). `sd` and `se` are `null` when `n < 2`. Reports `unrated` units missing a usable baseline. Hypothesis testing is left to downstream tools. The chart breaks a treatment’s line wherever an observation counts other classes than the one before it.
- **Excel export (`.xlsx`)**: **Records** and **Rates** have a numeric value and a status column for each observation. The status identifies the reading source, class coverage, unclear photos and exclusions; on **Rates**, baseline-gap explanations are appended only when an included reading lacks a rate, citing the baseline date for non-zero gaps. Missing or excluded values are blank. Both sheets give the unit’s latest culture status, its baseline count and any custom baseline date. **Summary** reports count and rate separately for every treatment and day, with n, mean, sample SD, SE and the reasons units lack rates. The workbook includes the effective version, archive status, unclear-photo policy, counted classes and experiment, treatment and observation notes. An archived experiment leaves out the model’s default counted classes, which can change later; each observation names its own.
- **Long CSV (`/experiments/$experiment/records.csv`)**: One row per unit and observation over the same cells as the workbook, for R, Prism or SPSS. Column names are fixed English identifiers in every language. `count` and `rate` follow the rules above, and each model class has a raw `class_<name>` count from the manual tally when that supplies the reading, otherwise from the confirmed annotation or the detection. An empty field means nobody counted that class; zero means none were found. Excluded rows keep their counts, so filter on `excluded` before analysis. `counted_classes` joins names with `;`. The file is UTF-8 with a byte order mark: `readr::read_csv` handles it, and base R needs `fileEncoding = "UTF-8-BOM"`.
