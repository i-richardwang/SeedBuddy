import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";

import type { TrainingReadiness } from "../../domain/corpus/read-model";
import { identifierLabel } from "../../domain/identifiers/schema";
import { m } from "../../paraglide/messages";
import { Button } from "../../ui/kit/Button";
import { Text } from "../../ui/kit/Text";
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
  if (training.active) {
    const active = training.active;
    return (
      <Button
        render={
          <Link
            to="/models/$model/runs/$runId"
            params={{
              model: active.modelId,
              runId: active.id,
            }}
          />
        }
        aria-label={m.training_open_active({ run: identifierLabel(active.id) })}
      >
        <TrainingRunState run={active} />
        {active.state.status === "running" ? (
          <Text as="span" size="xs" weight="medium" className="tabular-nums">
            {formatPercent(active.state.progress)}
          </Text>
        ) : null}
      </Button>
    );
  }

  const refusal = trainRefusal({ confirmedTrain, validation });
  const button = (
    <Button
      type="primary"
      icon={Play}
      disabled={refusal !== null}
      onClick={onClick}
    >
      {m.training_button()}
    </Button>
  );
  return refusal ? <Tooltip title={refusal}>{button}</Tooltip> : button;
}

function trainRefusal({
  confirmedTrain,
  validation,
}: {
  confirmedTrain: number;
  validation: number;
}) {
  if (!confirmedTrain) return m.training_need_train();
  if (!validation) return m.training_need_val();
  return null;
}
