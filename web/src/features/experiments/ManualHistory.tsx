import { requiredManualClasses } from "../../domain/experiments/measurement";
import type {
  Experiment,
  ManualRevision,
} from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Disclosure } from "../../ui/kit/Disclosure";
import { Text } from "../../ui/kit/Text";
import { formatCount } from "../../ui/numbers";
import { Timestamp } from "../../ui/Timestamp";
import { classCountsLabel } from "./labels";

/** Every manual count a unit has had on a day, newest first, with what each one changed. */
export function ManualHistory({
  history,
  experiment: { measurement, modelId },
}: {
  history: readonly ManualRevision[];
  experiment: Pick<Experiment, "measurement" | "modelId">;
}) {
  // What the experiment measures comes first, as in the dialog the counts were entered in.
  const leading = requiredManualClasses(measurement, { baselineDay: true });
  return (
    <Disclosure title={m.manual_history_label({ count: history.length })}>
      <ol className="flex flex-col gap-3">
        {history.map((revision, index) => (
          <li key={revision.id} className="flex flex-col">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <Text
                as="span"
                size="xs"
                type="tertiary"
                className="tabular-nums"
              >
                {m.manual_history_number({
                  number: formatCount(revision.number),
                })}
              </Text>
              {revision.tally ? (
                <Text as="span" size="xs" className="tabular-nums">
                  {classCountsLabel(revision.tally, modelId, {
                    previous: history[index + 1]?.tally ?? null,
                    leading,
                  })}
                </Text>
              ) : (
                <Text as="span" size="xs" type="warning">
                  {m.manual_history_withdrawn()}
                </Text>
              )}
            </span>
            <Text as="span" size="xs" type="tertiary">
              {revision.recordedBy === null ? null : (
                <>
                  {revision.recordedBy}
                  {" · "}
                </>
              )}
              <Timestamp value={revision.recordedAt} />
            </Text>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}
