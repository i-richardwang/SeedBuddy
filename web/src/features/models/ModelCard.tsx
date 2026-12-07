import { Link } from "@tanstack/react-router";
import { ChevronRight, Network } from "lucide-react";

import type { ModelOverview } from "../../domain/models/read-model";
import { m } from "../../paraglide/messages";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { SummaryCard, SummaryCardStats } from "../../ui/kit/SummaryCard";
import { Tag } from "../../ui/kit/Tag";
import { formatList } from "../../ui/lists";
import { classLabel, modelName } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";

export function ModelCard({
  model,
  confirmed,
  activeTraining,
  records,
  currentVersionId,
  pendingAiImages,
}: ModelOverview) {
  return (
    <SummaryCard
      icon={Network}
      title={modelName(model)}
      description={formatList(
        model.classes.map((name) => classLabel(name, model.id)),
      )}
      render={<Link to="/models/$model" params={{ model: model.id }} />}
      footer={
        <>
          <Flexbox horizontal align="center" gap={8} wrap="wrap">
            {currentVersionId ? (
              <Tag size="small" color="success">
                {m.model_status_enabled()}
              </Tag>
            ) : (
              <Tag size="small">{m.model_not_trained()}</Tag>
            )}
            {activeTraining ? (
              <Tag size="small" color="info">
                {activeTraining === "queued"
                  ? m.run_state_queued()
                  : m.run_state_training()}
              </Tag>
            ) : null}
            {pendingAiImages > 0 ? (
              <Link
                to="/models/$model"
                params={{ model: model.id }}
                search={{ tab: "review" }}
                className="inline-flex no-underline transition-opacity hover:opacity-80"
              >
                <Tag size="small" color="warning">
                  {m.model_pending_images({ count: pendingAiImages })}
                  <Icon icon={ChevronRight} size={12} />
                </Tag>
              </Link>
            ) : null}
          </Flexbox>
          <SummaryCardStats
            items={[
              {
                label: m.model_confirmed_samples(),
                value: `${formatCount(confirmed)} / ${formatCount(records.samples)}`,
              },
              {
                label: m.corpus_versions_tab(),
                value: formatCount(records.versions),
              },
              {
                label: m.experiments_label(),
                value: formatCount(records.experiments),
              },
            ]}
          />
        </>
      }
    />
  );
}
