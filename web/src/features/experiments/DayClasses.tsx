import type { DesignObservation } from "../../domain/experiments/read-model";
import type { Experiment } from "../../domain/experiments/schema";
import { Text } from "../../ui/kit/Text";
import { dayClasses } from "./labels";

/** Goes under a day that counted other classes than the measurement says. */
export function DayClasses({
  observation,
  experiment: { measurement, modelId },
}: {
  observation: DesignObservation;
  experiment: Pick<Experiment, "measurement" | "modelId">;
}) {
  const classes = dayClasses(observation, measurement, modelId);
  return classes ? (
    <Text as="div" size="xs" type="tertiary">
      {classes}
    </Text>
  ) : null;
}
