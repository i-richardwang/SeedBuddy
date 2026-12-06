import { Tag as TagIcon, Tags, Trash2, X } from "lucide-react";

import type { ModelTag } from "../../domain/corpus/schema";
import {
  attachTag,
  detachTag,
  removeModelSamples,
  setSamplesSplit,
} from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Button } from "../../ui/kit/Button";
import { DropdownMenu } from "../../ui/kit/DropdownMenu";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../../ui/kit/Toolbar";

export function SampleSelectionBar({
  model,
  tags,
  digests,
  clear,
  allLocked,
  selectAllMatching,
}: {
  model: string;
  tags: ModelTag[];
  digests: string[];
  clear: () => void;
  allLocked: boolean;
  selectAllMatching?: { count: number; onSelect: () => void };
}) {
  const action = useAsyncAction();
  const confirm = useConfirmDestructive();
  const selected = m.corpus_selection_count({ count: digests.length });
  return (
    <Toolbar aria-label={selected}>
      <Text
        as="span"
        size="xs"
        weight="medium"
        className="px-3 whitespace-nowrap tabular-nums"
      >
        {selected}
      </Text>
      {selectAllMatching ? (
        <ToolbarButton
          render={
            <Button type="text" onClick={selectAllMatching.onSelect}>
              {m.corpus_select_matching({ count: selectAllMatching.count })}
            </Button>
          }
        />
      ) : null}
      <ToolbarSeparator />
      <DropdownMenu
        disabled={action.busy || allLocked}
        items={(
          [
            { key: "train", label: m.image_split_train() },
            { key: "val", label: m.image_split_val() },
          ] as const
        ).map(({ key, label }) => ({
          key,
          label,
          onClick: () =>
            void action.run(
              () => setSamplesSplit({ data: { model, digests, split: key } }),
              m.corpus_update_failed(),
              {
                onSuccess: (result) =>
                  toast.success(m.corpus_split_result(result)),
              },
            ),
        }))}
      >
        <Button type="text" render={<ToolbarButton />}>
          {m.image_split()}
        </Button>
      </DropdownMenu>
      {tags.length > 0
        ? (
            [
              ["attach", m.corpus_attach_tag(), attachTag, Tags],
              ["detach", m.corpus_detach_tag(), detachTag, TagIcon],
            ] as const
          ).map(([key, label, apply, icon]) => (
            <DropdownMenu
              key={key}
              disabled={action.busy}
              items={tags.map((tag) => ({
                key: tag.id,
                label: tag.name,
                onClick: () =>
                  void action.run(
                    () => apply({ data: { model, tag: tag.id, digests } }),
                    m.corpus_update_failed(),
                  ),
              }))}
            >
              <Button type="text" icon={icon} render={<ToolbarButton />}>
                {label}
              </Button>
            </DropdownMenu>
          ))
        : null}
      <ToolbarButton
        disabled={action.busy}
        render={
          <Button
            type="text"
            danger
            icon={Trash2}
            onClick={() =>
              confirm({
                title: m.corpus_remove_selected({ count: digests.length }),
                confirmLabel: m.remove_action(),
                failure: m.corpus_image_not_removed(),
                onConfirm: async () => {
                  await removeModelSamples({ data: { model, digests } });
                },
                onSuccess: clear,
              })
            }
          >
            {m.remove_action()}
          </Button>
        }
      />
      <ToolbarSeparator />
      <ToolbarButton
        render={
          <ActionIcon
            icon={X}
            title={m.experiment_selection_clear()}
            onClick={clear}
          />
        }
      />
    </Toolbar>
  );
}
