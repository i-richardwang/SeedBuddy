# Readings

Rules for per-unit counts, exclusions, germination rates, treatment summaries, and Excel exports. `web/src/domain/experiments/analysis.ts:unitAnalysis` is the single source of truth shared by the UI, summaries, Agent API, and workbook export.

## Classes and observations

- Built-in `seed-detector` classifies each visible seed into one of four states: `germinated` (radicle/shoot broke coat; stays germinated), `empty` (no embryo), `dead` (dead embryo), `ungerminated` (intact). Seeds occluded by grown seedlings are left unboxed.
- A detection supplies a reading only when its version supports every class requested for that count. A supported class with no boxes contributes zero. If coverage is incomplete, the sheet reports a null reading and lists the missing counted classes in `unfoundClasses`.
- Experiments select the recognition model. Each observation selects `countedClasses` (≥1 class) from that model. Changing `countedClasses` recounts existing stored tallies without re-running inference. Typical germination design: Day 0 counts `["ungerminated", "germinated", "dead"]` (excluding `empty`); later days count `["germinated"]`.

## Precedence

Each `(unit, observation)` cell holds at most one photo and one manual tally:
1. **Manual tally** (highest precedence when complete): must supply every class in `countedClasses`. An omitted manual class is unanswered. When the question expands beyond the manual tally, the cell falls back to an eligible photo reading or becomes empty.
2. **Confirmed canonical annotation** (`review`), including a confirmed image with zero boxes.
3. **Detection from the pinned experiment version or, for a following experiment, the model default** (`detection`).

A detection counts only while it matches the image’s current dish framing ([Images](images.md#dish-analysis)).

Archiving freezes the experiment’s records, version binding and evidence, and stops new inference demand from its observations. Each photo keeps the confirmed annotation, detection and unclear mark it had. If photos are still waiting for detection, failed, or have no reading, the workbench lists how many and asks before archiving. Detections missing at that moment are not filled in later. Reopen the experiment, let them finish and archive it again. Later corrections to the same image change only active experiments and the corpus. An archived experiment without a pinned version has no detection source. Reopen the experiment to edit its records and follow live evidence again. In an active experiment, drafts and pending AI suggestions are available for review in the workbench. Confirming a draft makes it eligible for experiment counts and, for a model sample, future training snapshots.

## Baselines and rates

- **Baseline**: Denominator for a unit's rates—defaults to the unit's count on the experiment's first observation.
- **Custom baseline**: A user may assign a later observation as a unit's baseline (evaluated over the **first observation's** `countedClasses`; never inferred automatically). Deleting that observation reverts the unit to the first observation.
- **Nullability**: A baseline is missing (`gap`: `unread` | `unclear` | `event`) if that observation has no valid count over those classes or is excluded. A valid count of zero retains its source and count and has gap `zero`.
- **Rate**: `cellCount / baselineCount` requires an included reading strictly after the effective baseline and a positive denominator. Rates above 100% retain their measured value and carry a warning in the workbench and export.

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

- **Treatment summary (`domain/experiments/summary.ts`)**: Always aggregates across **all units** (never paginated subsets), treating each **unit** as one replicate (`n = included units`, never seed count). Treatment rate is the mean of per-unit rates (not pooled totals). `sd` and `se` are `null` when `n < 2`. Reports `unrated` units missing a usable baseline. Hypothesis testing is left to downstream tools.
- **Excel export (`.xlsx`)**: **Records** and **Rates** have a numeric value and a status column for each observation. The status identifies the reading source, class coverage, unclear photos and exclusions; on **Rates**, baseline-gap explanations are appended only when an included reading lacks a rate, citing the baseline date for non-zero gaps. Missing or excluded values are blank. Both sheets give the unit’s latest culture status, its baseline count and any custom baseline date. **Summary** reports count and rate separately for every treatment and day, with n, mean, sample SD, SE and the reasons units lack rates. The workbook includes the effective version, archive status, unclear-photo policy, counted classes and experiment, treatment and observation notes.
