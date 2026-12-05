import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";

import type { TrainingReadiness } from "../../domain/corpus/read-model";
import { identifierLabel } from "../../domain/identifiers/schema";
import { m } from "../../paraglide/messages";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import { TextLink } from "../../ui/kit/TextLink";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatPercent } from "../../ui/numbers";
import { TrainingRunState } from "./TrainingRunState";

export function TrainButton({
  confirmedTrain,
  validation,
  training,
  onClick,
}: {
  confirmedTrain: number;
  validation: number;
  training: TrainingReadiness;
  onClick: () => void;
}) {
  const refusal = trainRefusal({ confirmedTrain, validation, training });
  return (
    <Flexbox horizontal align="center" gap={12} wrap="wrap">
      <Tooltip title={refusal}>
        <Button
          type="primary"
          icon={Play}
          disabled={refusal !== null}
          onClick={onClick}
        >
          {m.training_button()}
        </Button>
      </Tooltip>
      {training.active && (
        <TextLink
          render={
            <Link
              to="/models/$model/runs/$runId"
              params={{
                model: training.active.modelId,
                runId: training.active.id,
              }}
            />
          }
        >
          <Flexbox horizontal align="center" gap={6}>
            <TrainingRunState run={training.active} />
            {training.active.state.status === "running"
              ? formatPercent(training.active.state.progress)
              : null}
            <span>
              {m.training_open_active({
                run: identifierLabel(training.active.id),
              })}
            </span>
          </Flexbox>
        </TextLink>
      )}
    </Flexbox>
  );
}

function trainRefusal({
  confirmedTrain,
  validation,
  training,
}: {
  confirmedTrain: number;
  validation: number;
  training: TrainingReadiness;
}) {
  if (training.active !== null) return m.training_refused_active();
  if (!confirmedTrain) return m.training_need_train();
  if (!validation) return m.training_need_val();
  return null;
}
