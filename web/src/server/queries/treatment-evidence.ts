import { composition } from "../../domain/experiments/composition";
import type { TreatmentEvidence } from "../../domain/experiments/evidence";
import type { ObservationRef } from "../../domain/experiments/schema";
import { sheetRows } from "../../domain/experiments/sheet";
import { treatmentDaySummary } from "../../domain/experiments/summary";
import { manualReadingHistory } from "../experiments/public";
import { snapshot } from "../infra/db/client";
import { experimentDesign } from "./experiment-design";
import { experimentRecords, listImageCells } from "./experiment-records";

/** Null when the experiment has no such treatment or observation. */
export function treatmentEvidence(
  ref: ObservationRef & { treatment: string },
): Promise<TreatmentEvidence | null> {
  return snapshot(async (db) => {
    const design = await experimentDesign(ref.experiment, db);
    const observation = design?.observations.find(
      (day) => day.id === ref.observation,
    );
    if (
      !design ||
      !observation ||
      !design.treatments.some((item) => item.id === ref.treatment)
    )
      return null;
    const units = { treatment: ref.treatment };
    const inDay = { units, observation: observation.id };
    // Every day is read, for the denominators and the day compared with. Box scores are heavy, so
    // only the day in view brings them.
    const [records, scored, history] = await Promise.all([
      experimentRecords(design, db, units),
      listImageCells(design.experiment, db, inDay, true),
      manualReadingHistory(ref.experiment, inDay, db),
    ]);
    const { observations } = design;
    const inView = new Map(scored.map((image) => [image.id, image]));
    const rows = sheetRows({
      ...records,
      images: records.images.map((image) => inView.get(image.id) ?? image),
    });
    const at = observations.indexOf(observation);
    return {
      summary: treatmentDaySummary(
        ref.treatment,
        rows,
        observations,
        observation,
      ),
      units: rows.map(({ unit, cells }) => {
        const cell = cells[at]!;
        const standing = history
          .get(unit.id)
          ?.find(({ id }) => id === cell.manual?.revisionId);
        return {
          unit: { id: unit.id, code: unit.code },
          cell,
          manual: standing
            ? { number: standing.number, recordedBy: standing.recordedBy }
            : null,
        };
      }),
      composition: {
        count: composition(rows, observations, observation, "count"),
        rate: composition(rows, observations, observation, "rate"),
      },
    };
  });
}
