import { ChevronDown, Lock } from "lucide-react";

import type { SampleOverview } from "../../domain/corpus/read-model";
import type { ModelTag } from "../../domain/corpus/schema";
import { attachTag, detachTag, setSampleSplit } from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Button } from "../../ui/kit/Button";
import { DropdownMenu } from "../../ui/kit/DropdownMenu";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Select } from "../../ui/kit/Select";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { OverflowTooltip, Tooltip } from "../../ui/kit/Tooltip";
import { formatList } from "../../ui/lists";
import { splitLabel } from "./labels";

export function SplitBadge({
  sample,
}: {
  sample: Pick<SampleOverview, "split" | "splitLocked">;
}) {
  if (sample.splitLocked) {
    return (
      <Tooltip title={m.corpus_split_locked()}>
        <Tag size="small">
          <Icon icon={Lock} size={12} />
          {splitLabel(sample.split)}
        </Tag>
      </Tooltip>
    );
  }
  return <Tag size="small">{splitLabel(sample.split)}</Tag>;
}

export function SplitControl({
  model,
  sample,
}: {
  model: string;
  sample: Pick<
    SampleOverview,
    "digest" | "split" | "splitLocked" | "dishSamples"
  >;
}) {
  const { busy, run } = useAsyncAction();
  if (sample.splitLocked) return <SplitBadge sample={sample} />;
  return (
    <Flexbox gap={4} align="start">
      <Select
        aria-label={m.image_split()}
        size="small"
        variant="borderless"
        flush="start"
        block={false}
        popupWidth="content"
        disabled={busy}
        value={sample.split}
        options={[
          ...(["train", "val"] as const).map((value) => ({
            value,
            label: splitLabel(value),
          })),
        ]}
        onChange={(split) => {
          if (split === "train" || split === "val")
            void run(
              () =>
                setSampleSplit({
                  data: { model, digest: sample.digest, split },
                }),
              m.corpus_update_failed(),
            );
        }}
      />
      {sample.dishSamples > 1 ? (
        <Text size="xs" type="tertiary">
          {m.corpus_split_dish({ count: sample.dishSamples })}
        </Text>
      ) : null}
    </Flexbox>
  );
}

export function SampleTags({
  model,
  sample,
  tags,
}: {
  model: string;
  sample: Pick<SampleOverview, "digest" | "tags">;
  tags: ModelTag[];
}) {
  const { busy, run } = useAsyncAction();
  const active = tags.filter((t) => sample.tags.includes(t.id));
  if (!tags.length) return null;
  const full = formatList(active.map((tag) => tag.name));
  const menu = (
    <DropdownMenu
      items={tags.map((tag) => ({
        type: "checkbox",
        key: tag.id,
        label: tag.name,
        checked: sample.tags.includes(tag.id),
        disabled: busy,
        onChange: (checked) =>
          void run(
            () =>
              (checked ? attachTag : detachTag)({
                data: { model, tagId: tag.id, digests: [sample.digest] },
              }),
            m.corpus_update_failed(),
          ),
      }))}
    >
      <Button
        size="small"
        type="text"
        flush="start"
        aria-label={m.item_actions({ name: m.corpus_tags() })}
      >
        <Flexbox as="span" horizontal align="center" gap={4}>
          {active.length === 0 ? (
            <Text as="span" size="xs" type="tertiary">
              {m.corpus_no_tag()}
            </Text>
          ) : active.length === 1 ? (
            <OverflowTooltip title={full}>
              <Text as="span" size="xs" ellipsis className="max-w-36">
                {active[0]!.name}
              </Text>
            </OverflowTooltip>
          ) : (
            <>
              <Text as="span" size="xs" ellipsis className="max-w-28">
                {active[0]!.name}
              </Text>
              <Tag size="small">+{active.length - 1}</Tag>
            </>
          )}
          <Text as="span" type="secondary" className="inline-flex flex-none">
            <Icon icon={ChevronDown} size={14} />
          </Text>
        </Flexbox>
      </Button>
    </DropdownMenu>
  );
  // The trigger retains focus as the selection count changes.
  return (
    <Tooltip disabled={active.length < 2} title={full}>
      <span className="inline-flex">{menu}</span>
    </Tooltip>
  );
}
