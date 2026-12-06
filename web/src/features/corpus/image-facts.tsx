import type { SampleOverview } from "../../domain/corpus/read-model";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Flexbox } from "../../ui/kit/Flex";
import { Status } from "../../ui/kit/Status";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { UnclearTag } from "../images/unclear";
import { sampleStateLabel, sampleStateTone } from "./labels";

export function ImageStatus({ image }: { image: SampleOverview }) {
  const { state } = image;
  return (
    <Flexbox horizontal align="center" gap={8} wrap="wrap">
      <Status tone={sampleStateTone(state)}>{sampleStateLabel(state)}</Status>
      {image.inferenceStatus === "failed" && (
        <Tag size="small" color="warning">
          {m.sample_inference_failed()}
        </Tag>
      )}
      {image.hasPendingAi ? (
        <Tag size="small" color="warning">
          {image.pendingAiInitial
            ? m.ai_initial_tag()
            : image.pendingAiCount > 0
              ? m.ai_pending_tag_count({ count: image.pendingAiCount })
              : m.ai_suggestions_label()}
        </Tag>
      ) : null}
    </Flexbox>
  );
}

export function hasQualityNotes(image: SampleOverview): boolean {
  return image.unclear;
}

export function ImageQuality({ image }: { image: SampleOverview }) {
  return image.unclear ? <UnclearTag /> : <Absent />;
}

export function BoxCount({ image }: { image: SampleOverview }) {
  if (image.state === "reviewed" && image.reviewCount !== null)
    return <>{formatCount(image.reviewCount)}</>;
  const unreviewed = image.draftCount ?? image.detectionCount;
  if (unreviewed === null) return <Absent />;
  const tip =
    image.draftCount !== null
      ? m.annotation_draft_label()
      : m.annotation_standing_detection();
  return (
    <Tooltip title={tip}>
      <Text as="span" type="tertiary">
        {formatCount(unreviewed)}
      </Text>
    </Tooltip>
  );
}
