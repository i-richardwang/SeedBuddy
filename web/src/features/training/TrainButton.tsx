import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";

import type { TrainingReadiness } from "../../domain/corpus/read-model";
import { identifierLabel } from "../../domain/identifiers/schema";
import { m } from "../../paraglide/messages";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { formatPercent } from "../../ui/numbers";
import { TrainingRunState } from "./TrainingRunState";

export function TrainButton({
  modelId,
  confirmedTrain,
  validation,
  training,
  onClick,
}: {
  modelId?: string;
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
        {active.state.status === "running"
          ? formatPercent(active.state.progress)
          : null}
      </Button>
    );
  }

  const refusal = trainRefusal({ confirmedTrain, validation });
  return (
    <Flexbox horizontal align="center" gap={12} wrap="wrap">
      <Button
        type="primary"
        icon={Play}
        disabled={refusal !== null}
        onClick={onClick}
      >
        {m.training_button()}
      </Button>
      {refusal ? (
        <Text as="span" size="xs" type="secondary">
          {refusal}
          {modelId ? (
            <>
              {" "}
              <TextLink
                render={
                  <Link
                    to="/models/$model"
                    params={{ model: modelId }}
                    search={{ tab: "samples" }}
                  />
                }
              >
                {m.corpus_samples_tab()}
              </TextLink>
            </>
          ) : null}
        </Text>
      ) : null}
    </Flexbox>
  );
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
