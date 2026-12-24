import type { DesignObservation } from "../../domain/experiments/read-model";
import type { Experiment } from "../../domain/experiments/schema";
import { Text } from "../../ui/kit/Text";
import { countedClasses, countsByDay } from "./labels";

/**
 * Goes under a day and says what it counted, in a result whose days did not all count the same. Every
 * day then says so, those that agree with the measurement too: a day with nothing under it would leave
 * the reader to guess.
 */
export function DayClasses({
  observation,
  observations,
  experiment: { measurement, modelId },
}: {
  observation: DesignObservation;
  observations: readonly DesignObservation[];
  experiment: Pick<Experiment, "measurement" | "modelId">;
}) {
  return countsByDay(observations, measurement) ? (
    <Text as="div" size="xs" type="tertiary">
      {countedClasses(observation.numeratorClasses, modelId)}
    </Text>
  ) : null;
}
