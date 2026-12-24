import {
  treatmentEvidence as evidenceOf,
  type TreatmentEvidence,
  type TreatmentEvidenceRequest,
} from "../../domain/experiments/evidence";
import type { ExperimentResult } from "../../domain/experiments/result";
import { type Executor, snapshot } from "../infra/db/client";
import { listImageCells } from "./experiment-records";
import { readResult, resultContext } from "./read-result";

/** Null when the result has no such treatment or observation. */
export function treatmentEvidence({
  experiment,
  release,
  ...at
}: TreatmentEvidenceRequest): Promise<TreatmentEvidence | null> {
  return snapshot(async (db) => {
    const read = await readResult(
      experiment,
      release === null ? "live" : { releaseId: release },
      db,
    );
    if (!read) return null;
    // A release kept its box scores.
    const result = read.release
      ? read.result
      : await scoredOn(read.result, at, db);
    return evidenceOf(result, at, resultContext(read));
  });
}

/** Box scores are heavy, so only the units and the day in view bring them. */
async function scoredOn(
  result: ExperimentResult,
  { treatment, observation }: { treatment: string; observation: string },
  db: Executor,
): Promise<ExperimentResult> {
  const scored = await listImageCells(
    result.design.experiment.id,
    db,
    { units: { treatment }, observation },
    true,
  );
  const uncertainty = new Map(
    scored.map((cell) => [cell.id, cell.uncertainty]),
  );
  return {
    ...result,
    rows: result.rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) =>
        cell.image && uncertainty.has(cell.image.id)
          ? {
              ...cell,
              image: {
                ...cell.image,
                uncertainty: uncertainty.get(cell.image.id)!,
              },
            }
          : cell,
      ),
    })),
  };
}
