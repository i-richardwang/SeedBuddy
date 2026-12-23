import type { Measurement } from "../../domain/experiments/measurement";
import type { Denominator } from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
} from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { UnitBaselineDialog } from "./UnitBaselineDialog";
import { UnitInitialCountDialog } from "./UnitInitialCountDialog";
import type { UnitChoice } from "./unit-choice";

interface DenominatorSetting {
  label: string;
  menu: string;
  /** Why the setting has nothing to offer yet. */
  unavailable: string | null;
}

/** What a unit can set about its denominator. A visible proportion leaves it nothing to set. */
export function denominatorSetting(
  { baselineMode }: Pick<Measurement, "baselineMode">,
  observations: readonly ExperimentObservation[],
): DenominatorSetting | null {
  switch (baselineMode) {
    case "measured_day":
      return {
        label: m.unit_baseline(),
        menu: m.unit_baseline_menu(),
        unavailable:
          observations.length < 2
            ? m.unit_selection_need_two_observations()
            : null,
      };
    case "fixed_count":
      return {
        label: m.unit_initial_count(),
        menu: m.unit_initial_count_menu(),
        unavailable: null,
      };
    case "same_day":
      return null;
  }
}

/** The dialog behind `denominatorSetting`. */
export function UnitDenominatorDialog({
  experiment: { id, measurement },
  observations,
  days,
  ...dialog
}: {
  experiment: Experiment;
  choice: UnitChoice;
  observations: ExperimentObservation[];
  /** What each day would give as the denominator, where one unit is chosen. */
  days?: ReadonlyMap<string, Denominator>;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const setting = denominatorSetting(measurement, observations);
  if (!setting || setting.unavailable !== null) return null;
  return measurement.baselineMode === "fixed_count" ? (
    <UnitInitialCountDialog
      experiment={id}
      defaultInitialCount={measurement.defaultInitialCount}
      {...dialog}
    />
  ) : (
    <UnitBaselineDialog
      experiment={id}
      observations={observations}
      days={days}
      {...dialog}
    />
  );
}
